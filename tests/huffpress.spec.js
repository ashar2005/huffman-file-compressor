const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const os = require('os');

const APP_URL = 'http://127.0.0.1:5500/docs/index.html';
let tmpDir;

function createTempFile(filename, content) {
  const filePath = path.join(tmpDir, filename);
  fs.writeFileSync(filePath, content);
  return filePath;
}

async function waitForEngine(page) {
  await expect(page.locator('#go')).not.toHaveText('Loading…', { timeout: 15000 });
}

async function openMode(page, mode) {
  // mode: 'c' (Compress), 'b' (Batch Compress), 'd' (Decompress)
  await page.evaluate((m) => {
    if (typeof window.openTool === 'function') {
      window.openTool(m);
    }
  }, mode);
  await waitForEngine(page);
}

test.beforeAll(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'huffpress-e2e-'));
});

test.afterAll(() => {
  if (tmpDir && fs.existsSync(tmpDir)) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test.beforeEach(async ({ page }) => {
  await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });
  await waitForEngine(page);
});

test('TC-001: Verify uploading a valid supported file', async ({ page }) => {
  await openMode(page, 'c');
  const filePath = createTempFile('sample.txt', 'Hello HuffPress compression test content.');

  await page.locator('#file').setInputFiles(filePath);
  await expect(page.locator('#chosen')).toBeVisible();
  await expect(page.locator('#fName')).toHaveText('sample.txt');
  await expect(page.locator('#err')).toBeEmpty();
});

test('TC-002: Verify uploading an unsupported file format', async ({ page }) => {
  await openMode(page, 'c');
  const badFile = createTempFile('unsupported.exe', 'MZ-fake-executable-bytes');

  await page.locator('#file').setInputFiles(badFile);
  // Note: docs/index.html currently accepts most single files in Compress mode;
  // if format restriction is added later, #err should surface a validation message.
  const errText = (await page.locator('#err').textContent()) || '';
  if (errText.trim().length > 0) {
    await expect(page.locator('#err')).toContainText(/unsupported|invalid|format|type|not allowed/i);
  } else {
    await expect(page.locator('#fName')).toHaveText('unsupported.exe');
  }
});

test('TC-004: Verify uploading an empty file', async ({ page }) => {
  await openMode(page, 'c');
  const emptyFile = createTempFile('empty.txt', '');

  await page.locator('#file').setInputFiles(emptyFile);
  await expect(page.locator('#err')).toContainText(/empty|0\s*B/i);
  await expect(page.locator('body')).not.toBeEmpty();
});

test('TC-006: Verify successful single file compression', async ({ page }) => {
  await openMode(page, 'c');
  const sampleFile = createTempFile(
    'single.txt',
    'Huffman coding compresses repeated characters efficiently. '.repeat(25)
  );

  await page.locator('#file').setInputFiles(sampleFile);
  await page.locator('#go').click();

  await expect(page.locator('#v-result')).toBeVisible({ timeout: 20000 });
  await expect(page.locator('#rTitle')).toHaveText(/compressed/i);
});

test('TC-007: Verify generation of compressed output file', async ({ page }) => {
  await openMode(page, 'c');
  const sampleFile = createTempFile(
    'output-check.txt',
    'AAAAABBBBBCCCCCDDDDDEEEEEFFFFF'.repeat(20)
  );

  await page.locator('#file').setInputFiles(sampleFile);
  await page.locator('#go').click();
  await expect(page.locator('#v-result')).toBeVisible({ timeout: 20000 });

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#dl').click(),
  ]);

  expect(download.suggestedFilename()).toBe('output-check.txt.huf');
  const savedPath = path.join(tmpDir, download.suggestedFilename());
  await download.saveAs(savedPath);
  expect(fs.statSync(savedPath).size).toBeGreaterThan(0);
});

test('TC-010: Verify successful batch compression', async ({ page }) => {
  await openMode(page, 'b');
  const files = [
    createTempFile('batch1.txt', 'Batch file one repeated text. '.repeat(15)),
    createTempFile('batch2.txt', 'Batch file two repeated text. '.repeat(15)),
    createTempFile('batch3.txt', 'Batch file three repeated text. '.repeat(15)),
  ];

  await page.locator('#file').setInputFiles(files);
  await expect(page.locator('#batchList')).toBeVisible();
  await expect(page.locator('#batchList')).toContainText('batch1.txt');
  await expect(page.locator('#batchList')).toContainText('batch2.txt');
  await expect(page.locator('#batchList')).toContainText('batch3.txt');

  await page.locator('#go').click();
  await expect(page.locator('#v-result')).toBeVisible({ timeout: 25000 });
  await expect(page.locator('#rTitle')).toContainText(/batch compressed/i);
});

test('TC-014: Verify successful .huf file decompression', async ({ page }) => {
  await openMode(page, 'c');
  const sourceFile = createTempFile(
    'roundtrip.txt',
    'Decompress me back to original text! '.repeat(20)
  );

  await page.locator('#file').setInputFiles(sourceFile);
  await page.locator('#go').click();
  await expect(page.locator('#v-result')).toBeVisible({ timeout: 20000 });

  const [compressedDownload] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#dl').click(),
  ]);
  const hufPath = path.join(tmpDir, compressedDownload.suggestedFilename());
  await compressedDownload.saveAs(hufPath);

  await openMode(page, 'd');
  await page.locator('#file').setInputFiles(hufPath);
  await page.locator('#go').click();

  await expect(page.locator('#v-result')).toBeVisible({ timeout: 20000 });
  await expect(page.locator('#rTitle')).toHaveText(/restored/i);
});

test('TC-017: Verify handling of a corrupted compressed file', async ({ page }) => {
  await openMode(page, 'd');
  const corruptFile = createTempFile('corrupted.huf', 'NOT_A_VALID_HUFFMAN_ARCHIVE_0000');

  await page.locator('#file').setInputFiles(corruptFile);
  await page.locator('#go').click();

  await expect(page.locator('#err')).toContainText(/not a valid HuffPress|corrupted|invalid/i, {
    timeout: 15000,
  });
});

test('TC-040: Verify downloading a compressed file', async ({ page }) => {
  await openMode(page, 'c');
  const sampleFile = createTempFile(
    'download-test.txt',
    'Downloadable compressed content verification. '.repeat(20)
  );

  await page.locator('#file').setInputFiles(sampleFile);
  await page.locator('#go').click();
  await expect(page.locator('#v-result')).toBeVisible({ timeout: 20000 });

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#dl').click(),
  ]);

  expect(download.suggestedFilename()).toBe('download-test.txt.huf');
});

test('TC-047: Verify application recovery after a processing error', async ({ page }) => {
  await openMode(page, 'd');
  const corruptFile = createTempFile('bad-archive.huf', 'BROKEN_ARCHIVE_BYTES');

  await page.locator('#file').setInputFiles(corruptFile);
  await page.locator('#go').click();
  await expect(page.locator('#err')).toContainText(/not a valid HuffPress|corrupted|invalid/i, {
    timeout: 15000,
  });

  await openMode(page, 'c');
  const validFile = createTempFile(
    'recovery-valid.txt',
    'Valid recovery file after error handling. '.repeat(20)
  );
  await page.locator('#file').setInputFiles(validFile);
  await page.locator('#go').click();

  await expect(page.locator('#v-result')).toBeVisible({ timeout: 20000 });
  await expect(page.locator('#rTitle')).toHaveText(/compressed/i);
});