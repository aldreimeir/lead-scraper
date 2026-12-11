// A local SMTP server (smtp-server) that captures what the app sends, and an in-memory IMAP inbox
// that stands in for imap.gmail.com through imap.js's client factory. Test-only.
import { SMTPServer } from 'smtp-server';
import { simpleParser } from 'mailparser';

export async function startMockSmtp({ user, pass }) {
  const state = { sent: [], rejectNext: null };
  const server = new SMTPServer({
    authOptional: false,
    allowInsecureAuth: true, // loopback only; the app requires TLS for any other host
    disabledCommands: ['STARTTLS'],
    logger: false,
    onAuth(auth, _session, cb) {
      if (auth.username === user && auth.password === pass) return cb(null, { user: auth.username });
      const err = new Error('5.7.8 Username and Password not accepted.');
      err.responseCode = 535;
      return cb(err);
    },
    onData(stream, session, cb) {
      const chunks = [];
      stream.on('data', (c) => chunks.push(c));
      stream.on('end', async () => {
        if (state.rejectNext) {
          const err = new Error(state.rejectNext.message);
          err.responseCode = state.rejectNext.code;
          state.rejectNext = null;
          return cb(err);
        }
        const raw = Buffer.concat(chunks);
        const parsed = await simpleParser(raw);
        state.sent.push({
          raw: raw.toString('utf8'),
          parsed,
          envelope: { from: session.envelope.mailFrom?.address, to: session.envelope.rcptTo.map((r) => r.address) },
          header: (name) => parsed.headers.get(name.toLowerCase()),
        });
        return cb();
      });
    },
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { state, port: server.server.address().port, close: () => new Promise((resolve) => server.close(resolve)) };
}

/** Minimal imapflow look-alike: connect / getMailboxLock / search / fetch / logout. */
export function createFakeImap({ user, pass }) {
  const box = { user, pass, uidValidity: 7001, messages: [], connects: 0, nextUid: 101 };
  class FakeImapClient {
    constructor(options) {
      this.options = options;
      this.mailbox = null;
    }

    async connect() {
      if (this.options.auth?.user !== box.user || this.options.auth?.pass !== box.pass) {
        const err = new Error('Command failed');
        err.authenticationFailed = true;
        err.responseText = 'Invalid credentials (Failure)';
        throw err;
      }
      box.connects += 1;
    }

    close() {}

    async logout() {}

    async getMailboxLock() {
      const uids = box.messages.map((m) => m.uid);
      this.mailbox = { path: 'INBOX', uidValidity: BigInt(box.uidValidity), uidNext: (uids.length ? Math.max(...uids) : box.nextUid - 1) + 1 };
      return { release() {} };
    }

    async search(q) {
      if (q.since) return box.messages.filter((m) => m.date >= q.since).map((m) => m.uid);
      if (q.uid) {
        const from = Number(String(q.uid).split(':')[0]);
        const hits = box.messages.filter((m) => m.uid >= from).map((m) => m.uid);
        // IMAP returns the newest message for "n:*" even when n is past the end.
        return hits.length ? hits : box.messages.slice(-1).map((m) => m.uid);
      }
      return [];
    }

    async* fetch(range) {
      const want = new Set(String(range).split(',').map(Number));
      for (const m of box.messages) {
        if (want.has(m.uid)) yield { uid: m.uid, source: Buffer.from(m.source), emailId: m.emailId, threadId: m.threadId };
      }
    }
  }
  return {
    box,
    factory: (options) => new FakeImapClient(options),
    /** Delivers a message to the fake inbox. */
    receive({ from, to = box.user, subject, text, inReplyTo, references, messageId, headers = {} }) {
      const uid = box.nextUid;
      box.nextUid += 1;
      const lines = [
        `From: ${from}`,
        `To: ${to}`,
        `Subject: ${subject}`,
        `Date: ${new Date().toUTCString()}`,
        `Message-ID: ${messageId || `<m${uid}.${Date.now()}@mail.example.test>`}`,
        ...(inReplyTo ? [`In-Reply-To: ${inReplyTo}`] : []),
        ...(references ? [`References: ${references}`] : []),
        ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`),
        'MIME-Version: 1.0',
        'Content-Type: text/plain; charset=utf-8',
        'Content-Transfer-Encoding: 8bit',
        '',
        text,
      ];
      box.messages.push({ uid, date: new Date(), source: lines.join('\r\n'), emailId: String(9_000_000_000_000 + uid), threadId: String(8_000_000 + uid) });
      return uid;
    },
  };
}
