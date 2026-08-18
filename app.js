const express = require('express');
const { generateData, resolveConflicts } = require('./dataGenerator');
const { authenticate } = require('./userRegistry');
const { rateLimiter } = require('./rateLimiter');

const app = express();
app.use(express.json());

// Seed the in-memory database with synthetic fee transactions on startup
const rawTransactions = generateData();
const transactions = resolveConflicts(rawTransactions);

// Authentication Middleware
app.use((req, res, next) => {
  const authHeader = req.headers['authorization'];
  if (!authHeader) {
    return res.status(401).json({
      error: "Unauthorized",
      message: "Authorization header (Bearer token) is missing."
    });
  }

  const user = authenticate(authHeader);
  if (!user) {
    return res.status(401).json({
      error: "Unauthorized",
      message: "Invalid or expired token."
    });
  }

  // Save the authenticated user in the request object
  req.user = user;
  next();
});

// Rate Limiting Middleware (max 5 requests per 10 seconds per role/requester)
app.use(rateLimiter);

// Helper function to validate YYYY-MM-DD date format
function isValidDate(dateStr) {
  if (!dateStr || typeof dateStr !== 'string') return false;
  const regex = /^\d{4}-\d{2}-\d{2}$/;
  if (!regex.test(dateStr)) return false;
  const time = Date.parse(dateStr);
  return !isNaN(time);
}

/**
 * POST /report
 * Body parameters:
 * - role {string}: The role of the requester (must match the authenticated user's role)
 * - branches {Array<string>}: List of branches to query (optional/null for some roles, strictly validated for others)
 * - date_from {string}: Start date (YYYY-MM-DD)
 * - date_to {string}: End date (YYYY-MM-DD)
 * - student_id {string}: Specific student to filter by (optional/null)
 * - page {number}: Page number for pagination (optional, default 1)
 * - limit {number}: Page size for pagination (optional, default 10)
 */
app.post('/report', (req, res) => {
  const { role, branches, date_from, date_to, student_id } = req.body;
  const user = req.user;

  // --- 1. Date Range Validation (400 Bad Request) ---
  if (!date_from || !date_to) {
    return res.status(400).json({
      error: "Bad Request",
      message: "Both 'date_from' and 'date_to' are required."
    });
  }

  if (!isValidDate(date_from) || !isValidDate(date_to)) {
    return res.status(400).json({
      error: "Bad Request",
      message: "Invalid date format. Expected YYYY-MM-DD."
    });
  }

  const fromDate = new Date(date_from);
  const toDate = new Date(date_to);

  if (toDate < fromDate) {
    return res.status(400).json({
      error: "Bad Request",
      message: "'date_to' cannot be earlier than 'date_from'."
    });
  }

  // --- 2. Role Identity Verification (403 Forbidden) ---
  // Ensure the role supplied in the body matches the actual authenticated role.
  if (!role || role !== user.role) {
    return res.status(403).json({
      error: "Forbidden",
      message: "Role in request body does not match authenticated user's role."
    });
  }

  // --- 3. Role-Scoped Access Validation ---
  if (role === 'student') {
    // Rule: only their own record; no branches param allowed; date range capped to enrollment period
    if (student_id !== user.studentId) {
      return res.status(403).json({
        error: "Forbidden",
        message: "Students are only authorized to query their own student ID."
      });
    }

    if (branches !== undefined && branches !== null && (!Array.isArray(branches) || branches.length > 0)) {
      return res.status(403).json({
        error: "Forbidden",
        message: "Students are not allowed to query by branch."
      });
    }

    // Enrollment check
    const enrollStart = new Date(user.enrollmentStart);
    const enrollEnd = new Date(user.enrollmentEnd);
    if (fromDate < enrollStart || toDate > enrollEnd) {
      return res.status(403).json({
        error: "Forbidden",
        message: `Requested date range falls outside the student's enrollment period (${user.enrollmentStart} to ${user.enrollmentEnd}).`
      });
    }

  } else if (role === 'clerk') {
    // Rule: only their single assigned branch; date range capped at 30 days — reject anything wider with 400
    if (!Array.isArray(branches) || branches.length !== 1 || branches[0] !== user.assignedBranch) {
      return res.status(403).json({
        error: "Forbidden",
        message: `Clerks are only authorized to query their single assigned branch: ${user.assignedBranch}.`
      });
    }

    if (student_id !== undefined && student_id !== null) {
      // If clerk tries to query a student from another branch, we must check client side or enforce
      // But standard clerk can query student_id, as long as that student is in their branch.
      // We will validate during filtering or here if needed. Let's make sure the student is in clerk's branch.
    }

    // Date range cap check (max 30 days)
    const diffTime = Math.abs(toDate - fromDate);
    const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
    if (diffDays > 30) {
      return res.status(400).json({
        error: "Bad Request",
        message: "Clerks are restricted to a maximum date range of 30 days."
      });
    }

  } else if (role === 'branch_head') {
    // Rule: assigned a list of branches; can query any subset of their assigned branches, never one outside it
    if (!Array.isArray(branches) || branches.length === 0) {
      return res.status(400).json({
        error: "Bad Request",
        message: "Branch heads must specify a list of branches to query."
      });
    }

    const hasUnauthorizedBranch = branches.some(b => !user.assignedBranches.includes(b));
    if (hasUnauthorizedBranch) {
      return res.status(403).json({
        error: "Forbidden",
        message: `Branch heads can only query their assigned branches: [${user.assignedBranches.join(', ')}].`
      });
    }

  } else if (role === 'admin') {
    // Admin has full access, no checks required
  } else {
    return res.status(403).json({
      error: "Forbidden",
      message: "Unknown role type."
    });
  }

  // --- 4. Filtering In-Memory Database ---
  let filtered = transactions.filter(t => {
    const txDate = new Date(t.date);
    return txDate >= fromDate && txDate <= toDate;
  });

  // Filter by branches if parameter is provided
  if (Array.isArray(branches) && branches.length > 0) {
    filtered = filtered.filter(t => branches.includes(t.branch));
  }

  // Filter by student_id if parameter is provided
  if (student_id) {
    filtered = filtered.filter(t => t.student_id === student_id);
  }

  // If a role requested data but there's an explicit mismatch (e.g. clerk querying a student_id that does not exist in their branch)
  // return proper 403. Let's make sure we respect "If a role requests data outside its scope, return a proper 403 — never silently-filtered empty data"
  // For example, if a Clerk queries a student that belongs to another branch, the filtered list would be empty. 
  // We should detect if they requested a student from outside their branch scope.
  if (role === 'clerk' && student_id) {
    // Check if the requested student has any record outside the clerk's branch
    // Or if the student is assigned to another branch in our mock database/seeded transactions.
    const studentInAnotherBranch = transactions.find(t => t.student_id === student_id && t.branch !== user.assignedBranch);
    if (studentInAnotherBranch) {
      return res.status(403).json({
        error: "Forbidden",
        message: "You are not authorized to query students from other branches."
      });
    }
  }

  // --- 5. Aggregation (Grouping by student_id) ---
  // Grouping per student was chosen because it allows granular analytics for each individual 
  // student, enabling clerks/admins/heads to identify which student's fees are pending or overdue.
  const studentGroups = {};

  filtered.forEach(t => {
    if (!studentGroups[t.student_id]) {
      studentGroups[t.student_id] = {
        student_id: t.student_id,
        branch: t.branch,
        amount_collected: 0,
        amount_pending: 0,
        overdue_count: 0,
        total_billed: 0
      };
    }

    const group = studentGroups[t.student_id];
    group.total_billed += t.amount;

    if (t.status === 'paid') {
      group.amount_collected += t.amount;
    } else if (t.status === 'pending') {
      group.amount_pending += t.amount;
    } else if (t.status === 'overdue') {
      group.overdue_count += 1;
      // Overdue transactions also have an associated amount
      // We will keep track of overdue amount as pending/uncollected
      group.amount_pending += t.amount; 
    }
  });

  // Calculate collection percentage and format the list
  const aggregationResult = Object.values(studentGroups).map(group => {
    const totalBilled = group.total_billed;
    const collectionPercentage = totalBilled > 0
      ? parseFloat(((group.amount_collected / totalBilled) * 100).toFixed(1))
      : 100.0;

    return {
      student_id: group.student_id,
      branch: group.branch,
      amount_collected: group.amount_collected,
      amount_pending: group.amount_pending,
      overdue_count: group.overdue_count,
      collection_percentage: collectionPercentage
    };
  });

  // --- 6. Pagination ---
  const page = parseInt(req.body.page || req.query.page || 1, 10);
  const limit = parseInt(req.body.limit || req.query.limit || 10, 10);
  const totalCount = aggregationResult.length;
  const totalPages = Math.ceil(totalCount / limit);
  const startIndex = (page - 1) * limit;
  const endIndex = page * limit;

  const paginatedData = aggregationResult.slice(startIndex, endIndex);

  return res.status(200).json({
    page,
    limit,
    total_count: totalCount,
    total_pages: totalPages,
    data: paginatedData
  });
});

// Helper for tests to query raw data or resolved database
app.get('/transactions/raw', (req, res) => {
  // Only accessible if admin token is used
  if (req.user && req.user.role === 'admin') {
    return res.status(200).json(transactions);
  }
  return res.status(403).json({ error: "Forbidden" });
});

module.exports = app;
