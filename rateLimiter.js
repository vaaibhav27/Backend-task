/**
 * Basic In-Memory Rate Limiter Middleware
 * 
 * Limit: Max 5 requests per 10 seconds per (role, requester).
 * Returns: 429 Too Many Requests once exceeded.
 */

const WINDOW_MS = 10000; // 10 seconds
const MAX_REQUESTS = 5;

// In-memory store: { key: Array<number> (timestamps) }
const requestStore = new Map();

// Optional: clean up store periodically to prevent memory leaks in long-running processes
setInterval(() => {
  const now = Date.now();
  for (const [key, timestamps] of requestStore.entries()) {
    const validTimestamps = timestamps.filter(t => now - t < WINDOW_MS);
    if (validTimestamps.length === 0) {
      requestStore.delete(key);
    } else {
      requestStore.set(key, validTimestamps);
    }
  }
}, 30000).unref(); // unref so it doesn't keep the event loop alive in tests

/**
 * Express middleware for rate limiting
 */
function rateLimiter(req, res, next) {
  // If user is authenticated, rate limit by (role, requester/userId)
  // If not authenticated (e.g., failed auth middleware), we can rate limit by IP or general key
  const user = req.user;
  const role = user ? user.role : 'anonymous';
  const requester = user ? user.id : (req.ip || 'unknown_ip');
  
  const key = `${role}:${requester}`;
  const now = Date.now();
  
  if (!requestStore.has(key)) {
    requestStore.set(key, []);
  }
  
  const timestamps = requestStore.get(key);
  
  // Filter out timestamps outside the current window (older than 10 seconds)
  const validTimestamps = timestamps.filter(t => now - t < WINDOW_MS);
  
  if (validTimestamps.length >= MAX_REQUESTS) {
    return res.status(429).json({
      error: "Too Many Requests",
      message: "Rate limit exceeded. Max 5 requests per 10 seconds per (role, requester)."
    });
  }
  
  validTimestamps.push(now);
  requestStore.set(key, validTimestamps);
  
  next();
}

// Export clean function for testing reset if needed
function resetRateLimiter() {
  requestStore.clear();
}

module.exports = {
  rateLimiter,
  resetRateLimiter
};
