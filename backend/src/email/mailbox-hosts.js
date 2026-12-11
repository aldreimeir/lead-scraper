// Mail servers on this machine (the test-suite's) may skip TLS; every real server must use it.
export const isLoopback = (host) => ['localhost', '127.0.0.1', '::1'].includes(String(host || '').toLowerCase());
