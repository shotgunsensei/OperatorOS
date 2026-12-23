import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const apiRequire = createRequire(join(process.cwd(), 'apps', 'api', 'package.json'));
const { ImapFlow } = apiRequire('imapflow');
const { simpleParser } = apiRequire('mailparser');

test('maintained IMAP client preserves the adapter method contract without opening sockets', () => {
  assert.equal(apiRequire('imapflow/package.json').version, '1.7.8');
  for (const method of ['connect', 'getMailboxLock', 'status', 'search', 'fetchOne', 'messageFlagsAdd', 'logout', 'close']) {
    assert.equal(typeof ImapFlow.prototype[method], 'function', method);
  }
});

test('maintained MIME parser preserves bounded offline operational-email parsing', async () => {
  assert.equal(apiRequire('mailparser/package.json').version, '3.14.2');
  const message = await simpleParser(Buffer.from([
    'From: Operations <requester@example.invalid>',
    'To: Facilities <facilities@example.invalid>',
    'Subject: Synthetic equipment request',
    'Message-ID: <offline-regression@example.invalid>',
    'MIME-Version: 1.0',
    'Content-Type: multipart/alternative; boundary="synthetic-boundary"',
    '',
    '--synthetic-boundary',
    'Content-Type: text/plain; charset=utf-8',
    '',
    'Synthetic operational message. No delivery requested.',
    '--synthetic-boundary',
    'Content-Type: text/html; charset=utf-8',
    '',
    '<p>Synthetic operational message. No delivery requested.</p>',
    '--synthetic-boundary--',
  ].join('\r\n')), { skipHtmlToText: true, skipTextToHtml: true, skipImageLinks: true });
  assert.equal(message.subject, 'Synthetic equipment request');
  assert.equal(message.from.value[0].address, 'requester@example.invalid');
  assert.match(message.text, /Synthetic operational message/);
  assert.equal(message.attachments.length, 0);
  assert.equal(message.messageId, '<offline-regression@example.invalid>');
});

test('patched DOM dependency preserves HTML-only MIME text conversion', async () => {
  const mailRequire = createRequire(apiRequire.resolve('mailparser'));
  const htmlRequire = createRequire(mailRequire.resolve('html-to-text'));
  const parserRequire = createRequire(htmlRequire.resolve('htmlparser2'));
  assert.match(parserRequire.resolve('domutils'), /domutils@4\.1\.0(?:\/|\\)/);
  const document = htmlRequire('htmlparser2').parseDocument('<main><p>Hello <b>world</b></p></main>');
  assert.match(parserRequire('domutils').textContent(document), /Hello world/);
  const message = await simpleParser(Buffer.from([
    'From: Synthetic <sender@example.invalid>',
    'To: Synthetic <recipient@example.invalid>',
    'Subject: Offline HTML regression',
    'Content-Type: text/html; charset=utf-8',
    '',
    '<h1>Appointment</h1><table><tr><td>Room</td><td>42</td></tr></table><p><a href="https://example.invalid">Link</a></p>',
  ].join('\r\n')));
  assert.match(message.text, /Appointment/i);
  assert.match(message.text, /42/);
  assert.match(message.text, /Link/i);
  assert.match(message.html, /table/);
});

test('Twilio resolves the fixed Axios HTTP client without carrier requests', async () => {
  const twilioRequire = createRequire(apiRequire.resolve('twilio'));
  const axios = twilioRequire('axios');
  assert.equal(axios.VERSION, '1.21.0');
  assert.equal(typeof apiRequire('twilio'), 'function');
  const response = await axios.get('https://example.invalid', {
    adapter: async config => ({ data: { fixture: true }, status: 200, statusText: 'OK', headers: {}, config }),
  });
  assert.deepEqual(response.data, { fixture: true });
});
