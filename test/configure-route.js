// Integration test for reopening an already-installed addon's Configure page.
const assert = require('assert');
const { spawn } = require('child_process');
const net = require('net');

function getFreePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close((err) => err ? reject(err) : resolve(port));
    });
  });
}

(async () => {
  const port = await getFreePort();
  const child = spawn(process.execPath, ['server.js'], {
    cwd: require('path').join(__dirname, '..'),
    env: { ...process.env, PORT: String(port), PUBLIC_URL: `http://127.0.0.1:${port}` },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let logs = '';
  child.stdout.on('data', (chunk) => { logs += chunk; });
  child.stderr.on('data', (chunk) => { logs += chunk; });

  try {
    let ready = false;
    for (let i = 0; i < 50; i++) {
      if (child.exitCode !== null) throw new Error(`Server exited early: ${logs}`);
      try {
        const response = await fetch(`http://127.0.0.1:${port}/configure`);
        if (response.status === 200) { ready = true; break; }
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(ready, `Server did not become ready: ${logs}`);

    const savedConfig = {
      llmBaseURL: 'https://generativelanguage.googleapis.com/v1beta/openai',
      llmApiKey: 'test-key-not-real',
      llmModel: 'gemini-3.5-flash',
      targetLang: 'vi',
      sourceLang: 'en',
      systemPrompt: 'Keep names unchanged',
    };
    const segment = Buffer.from(JSON.stringify(savedConfig)).toString('base64url');
    const response = await fetch(`http://127.0.0.1:${port}/${segment}/configure`);
    const html = await response.text();

    assert.strictEqual(response.status, 200, 'configured /:segment/configure route should return 200');
    assert.ok(html.includes('EXISTING_CONFIG'), 'configure page should load saved configuration');
    assert.ok(html.includes('gemini-3.5-flash'), 'saved model should be present');
    assert.ok(html.includes('test-key-not-real'), 'saved API key should be restored into the form');
    assert.ok(html.includes('Keep names unchanged'), 'saved system prompt should be restored');

    console.log('Configure route test passed.');
  } finally {
    child.kill('SIGTERM');
  }
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
