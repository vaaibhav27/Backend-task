const request = require('supertest');
const app = require('../app');
const { resolveConflicts } = require('../dataGenerator');
const { resetRateLimiter } = require('../rateLimiter');

describe('Role-Scoped Fee Collection Analytics API Tests', () => {

  beforeEach(() => {
    // Reset rate limiter map before each test to ensure tests don't hit 429 randomly
    resetRateLimiter();
  });

  // --- Test Case 1: Clerk requesting a date range wider than 30 days (Expected: 400 Bad Request) ---
  test('Clerk requesting a date range wider than 30 days should return 400', async () => {
    const response = await request(app)
      .post('/report')
      .set('Authorization', 'Bearer clerk_ece_token')
      .send({
        role: 'clerk',
        branches: ['ECE'],
        date_from: '2026-07-01',
        date_to: '2026-08-15', // 45 days range
        student_id: null
      });

    expect(response.status).toBe(400);
    expect(response.body).toHaveProperty('error', 'Bad Request');
    expect(response.body.message).toContain('maximum date range of 30 days');
  });

  // --- Test Case 2: Branch Head querying a branch they are not assigned to (Expected: 403 Forbidden) ---
  test('Branch head querying an unassigned branch should return 403', async () => {
    const response = await request(app)
      .post('/report')
      .set('Authorization', 'Bearer head_cse_me_token')
      .send({
        role: 'branch_head',
        // head_cse_me is only assigned CSE and ME. Querying ECE is unauthorized.
        branches: ['CSE', 'ECE'], 
        date_from: '2026-07-01',
        date_to: '2026-07-15',
        student_id: null
      });

    expect(response.status).toBe(403);
    expect(response.body).toHaveProperty('error', 'Forbidden');
    expect(response.body.message).toContain('only query their assigned branches');
  });

  // --- Test Case 3: Duplicate/Conflicting record resolving correctly (Unit/Integration Test) ---
  test('Conflict resolution policy "Paid Wins" and "Overdue over Pending" resolves correctly', () => {
    const conflictingRecords = [
      // Conflict 1: Paid and Pending on same day for same student. Paid should win.
      { branch: 'CSE', date: '2026-07-01', student_id: 'STU_9999', amount: 1000, status: 'pending' },
      { branch: 'CSE', date: '2026-07-01', student_id: 'STU_9999', amount: 1000, status: 'paid' },

      // Conflict 2: Overdue and Pending on same day. Overdue should win.
      { branch: 'ME', date: '2026-07-02', student_id: 'STU_8888', amount: 2000, status: 'pending' },
      { branch: 'ME', date: '2026-07-02', student_id: 'STU_8888', amount: 2000, status: 'overdue' },

      // Normal Record
      { branch: 'EE', date: '2026-07-03', student_id: 'STU_7777', amount: 3000, status: 'pending' }
    ];

    const resolved = resolveConflicts(conflictingRecords);

    // Should merge 5 records into 3
    expect(resolved.length).toBe(3);

    const stu9999 = resolved.find(r => r.student_id === 'STU_9999');
    const stu8888 = resolved.find(r => r.student_id === 'STU_8888');
    const stu7777 = resolved.find(r => r.student_id === 'STU_7777');

    expect(stu9999).toBeDefined();
    expect(stu9999.status).toBe('paid'); // Paid Wins

    expect(stu8888).toBeDefined();
    expect(stu8888.status).toBe('overdue'); // Overdue wins over Pending

    expect(stu7777).toBeDefined();
    expect(stu7777.status).toBe('pending');
  });

  // --- Test Case 4: Happy path aggregation returns correct calculated numbers ---
  test('Happy path report aggregation calculates metrics accurately', async () => {
    // We will query using Admin to bypass all date/branch range checks and get full results
    const response = await request(app)
      .post('/report')
      .set('Authorization', 'Bearer admin_token')
      .send({
        role: 'admin',
        branches: ['CSE'],
        date_from: '2026-07-01',
        date_to: '2026-08-30',
        student_id: null,
        limit: 100 // fetch a large page size to analyze
      });

    expect(response.status).toBe(200);
    expect(response.body).toHaveProperty('page', 1);
    expect(response.body).toHaveProperty('data');
    expect(Array.isArray(response.body.data)).toBe(true);

    if (response.body.data.length > 0) {
      const record = response.body.data[0];
      // Verify aggregate schema
      expect(record).toHaveProperty('student_id');
      expect(record).toHaveProperty('branch', 'CSE');
      expect(record).toHaveProperty('amount_collected');
      expect(record).toHaveProperty('amount_pending');
      expect(record).toHaveProperty('overdue_count');
      expect(record).toHaveProperty('collection_percentage');

      // Verify mathematical logic
      // Since overdue transactions also count towards total billing (uncollected/pending fee), 
      // let's verify that collection_percentage matches amount_collected / (amount_collected + amount_pending)
      const collected = record.amount_collected;
      const pending = record.amount_pending;
      const total = collected + pending;
      
      const expectedPercentage = total > 0 ? parseFloat(((collected / total) * 100).toFixed(1)) : 100.0;
      expect(record.collection_percentage).toBe(expectedPercentage);
    }
  });

  // --- Test Case 5: Rate Limiter Middleware (Expected: 429 Too Many Requests) ---
  test('Rate Limiter blocks 6th request from same (role, requester) within 10 seconds window', async () => {
    const clerkPayload = {
      role: 'clerk',
      branches: ['ECE'],
      date_from: '2026-07-01',
      date_to: '2026-07-15',
      student_id: null
    };

    // Make 5 successful requests
    for (let i = 0; i < 5; i++) {
      const res = await request(app)
        .post('/report')
        .set('Authorization', 'Bearer clerk_ece_token')
        .send(clerkPayload);
      expect(res.status).toBe(200);
    }

    // 6th request should fail with 429 Too Many Requests
    const blockRes = await request(app)
      .post('/report')
      .set('Authorization', 'Bearer clerk_ece_token')
      .send(clerkPayload);

    expect(blockRes.status).toBe(429);
    expect(blockRes.body).toHaveProperty('error', 'Too Many Requests');
    expect(blockRes.body.message).toContain('Rate limit exceeded');
  });

  // --- Test Case 6: Student Access Restriction Check ---
  test('Student trying to query branches parameter or other student ID should return 403', async () => {
    // 1. Querying another student's ID
    const resId = await request(app)
      .post('/report')
      .set('Authorization', 'Bearer student_1001_token')
      .send({
        role: 'student',
        student_id: 'STU_1002', // student_1001 has STU_1001
        date_from: '2026-07-01',
        date_to: '2026-08-30'
      });
    expect(resId.status).toBe(403);
    expect(resId.body.message).toContain('query their own student ID');

    // 2. Supplying branches parameter
    const resBranch = await request(app)
      .post('/report')
      .set('Authorization', 'Bearer student_1001_token')
      .send({
        role: 'student',
        student_id: 'STU_1001',
        branches: ['CSE'],
        date_from: '2026-07-01',
        date_to: '2026-08-30'
      });
    expect(resBranch.status).toBe(403);
    expect(resBranch.body.message).toContain('not allowed to query by branch');

    // 3. Querying outside enrollment range (enrollment: 2026-07-01 to 2026-08-30)
    const resDate = await request(app)
      .post('/report')
      .set('Authorization', 'Bearer student_1001_token')
      .send({
        role: 'student',
        student_id: 'STU_1001',
        date_from: '2026-06-15', // outside start date
        date_to: '2026-08-30'
      });
    expect(resDate.status).toBe(403);
    expect(resDate.body.message).toContain('outside the student\'s enrollment period');
  });
});
