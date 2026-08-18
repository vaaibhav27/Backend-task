/**
 * Mock User Registry & Authentication Store
 * 
 * Used to enforce server-side access control.
 * Clients will pass a token in the Authorization header (e.g., "Bearer admin_token").
 * The server looks up the token here to retrieve the authenticated user's real permissions,
 * which are then validated against the requested scope in the POST /report body.
 */

const USERS = {
  admin_token: {
    id: "user_admin",
    name: "System Administrator",
    role: "admin"
  },
  clerk_ece_token: {
    id: "user_clerk_ece",
    name: "ECE Clerk",
    role: "clerk",
    assignedBranch: "ECE"
  },
  clerk_cse_token: {
    id: "user_clerk_cse",
    name: "CSE Clerk",
    role: "clerk",
    assignedBranch: "CSE"
  },
  head_cse_me_token: {
    id: "user_head_cse_me",
    name: "CSE & ME Branch Head",
    role: "branch_head",
    assignedBranches: ["CSE", "ME"]
  },
  student_1001_token: {
    id: "user_student_1001",
    name: "Student 1001",
    role: "student",
    studentId: "STU_1001",
    enrollmentStart: "2026-07-01",
    enrollmentEnd: "2026-08-30"
  }
};

/**
 * Looks up user by authorization token.
 * Supports "Bearer <token>" formatting.
 * 
 * @param {string} authHeader 
 * @returns {object|null} user record or null if not found
 */
function authenticate(authHeader) {
  if (!authHeader) return null;
  
  const parts = authHeader.split(' ');
  if (parts.length !== 2 || parts[0].toLowerCase() !== 'bearer') {
    return null;
  }
  
  const token = parts[1];
  return USERS[token] || null;
}

module.exports = {
  USERS,
  authenticate
};
