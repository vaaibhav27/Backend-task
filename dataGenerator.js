/**
 * Synthetic Fee Transaction Data Generator and Conflict Resolution
 * 
 * Target: Spanning 4 branches (CSE, ECE, ME, EE) and the last 60 days.
 * Mix: ~80% Paid, ~10% Pending, ~10% Overdue.
 * Total records: 500+ (with some intentional duplicates to test conflict resolution).
 */

const BRANCHES = ['CSE', 'ECE', 'ME', 'EE'];
const STATUSES = ['paid', 'pending', 'overdue'];

// Helper to format date as YYYY-MM-DD
function formatDate(date) {
  return date.toISOString().split('T')[0];
}

/**
 * Generates synthetic transaction records
 * @returns {Array<object>} array of raw fee-transaction records
 */
function generateData() {
  const records = [];
  const totalBaseRecords = 550;
  const now = new Date();

  // Create a pool of 120 student IDs, mapping each student to a fixed branch
  // This maintains consistency (e.g., student_id STU_1001 is always CSE)
  const studentBranchMap = {};
  for (let i = 1; i <= 120; i++) {
    const studentId = `STU_${1000 + i}`;
    const branch = BRANCHES[i % BRANCHES.length];
    studentBranchMap[studentId] = branch;
  }

  // Generate base records
  for (let i = 0; i < totalBaseRecords; i++) {
    // Pick a random student
    const studentIds = Object.keys(studentBranchMap);
    const studentId = studentIds[Math.floor(Math.random() * studentIds.length)];
    const branch = studentBranchMap[studentId];

    // Pick a random date in the last 60 days
    const daysAgo = Math.floor(Math.random() * 60);
    const date = new Date(now);
    date.setDate(now.getDate() - daysAgo);
    const dateString = formatDate(date);

    // Realistic amount between 500 and 5000
    const amount = Math.floor(Math.random() * 45 + 5) * 100;

    // 80% paid, 10% pending, 10% overdue
    const rand = Math.random();
    let status = 'paid';
    if (rand >= 0.8 && rand < 0.9) {
      status = 'pending';
    } else if (rand >= 0.9) {
      status = 'overdue';
    }

    records.push({
      branch,
      date: dateString,
      student_id: studentId,
      amount,
      status
    });
  }

  // Generate ~30 intentional duplicates with conflicting statuses
  // e.g. for the same student on the same day, having both 'paid' and 'pending'
  for (let i = 0; i < 30; i++) {
    const baseRecord = records[Math.floor(Math.random() * records.length)];
    
    // Create a duplicate with conflicting status
    const conflictingStatus = baseRecord.status === 'paid' ? 'pending' : 'paid';
    const conflictingAmount = baseRecord.amount; // usually same amount

    records.push({
      branch: baseRecord.branch,
      date: baseRecord.date,
      student_id: baseRecord.student_id,
      amount: conflictingAmount,
      status: conflictingStatus
    });
  }

  return records;
}

/**
 * Resolves conflicting transaction records based on the "Paid Wins" conflict-resolution policy.
 * 
 * Conflict Resolution Policy:
 * For any given key of (branch, date, student_id):
 * 1. If any of the duplicate records has a status of 'paid', we treat the consolidated status as 'paid'.
 * 2. If no record is 'paid' but at least one is 'overdue', the status is 'overdue'.
 * 3. Otherwise, the status is 'pending'.
 * The transaction amount is taken from the winning status record.
 * 
 * @param {Array<object>} records 
 * @returns {Array<object>} consolidated records
 */
function resolveConflicts(records) {
  const grouped = {};

  records.forEach(record => {
    const key = `${record.branch}|${record.date}|${record.student_id}`;
    if (!grouped[key]) {
      grouped[key] = [];
    }
    grouped[key].push(record);
  });

  const resolved = [];

  for (const key in grouped) {
    const group = grouped[key];
    if (group.length === 1) {
      resolved.push(group[0]);
      continue;
    }

    // Resolve conflicts
    let winningRecord = group[0];
    
    // Check if there is any 'paid' record
    const paidRecord = group.find(r => r.status === 'paid');
    if (paidRecord) {
      winningRecord = paidRecord;
    } else {
      // Check if there is any 'overdue' record
      const overdueRecord = group.find(r => r.status === 'overdue');
      if (overdueRecord) {
        winningRecord = overdueRecord;
      } else {
        // Fallback to the first record, which will be 'pending'
        const pendingRecord = group.find(r => r.status === 'pending');
        if (pendingRecord) {
          winningRecord = pendingRecord;
        }
      }
    }

    resolved.push({
      branch: winningRecord.branch,
      date: winningRecord.date,
      student_id: winningRecord.student_id,
      amount: winningRecord.amount,
      status: winningRecord.status
    });
  }

  return resolved;
}

module.exports = {
  generateData,
  resolveConflicts,
  BRANCHES,
  STATUSES
};
