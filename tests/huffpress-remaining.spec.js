const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const os = require('os');
const JSZip = require('jszip');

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
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'huffpress-remaining-'));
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

test('TC-003: Verify uploading a file exceeding the 50 MB size limit', async ({ page }) => {
  await openMode(page, 'c');
  const bigFile = path.join(tmpDir, 'over-50mb.bin');
  const fd = fs.openSync(bigFile, 'w');
  fs.writeSync(fd, Buffer.alloc(1024 * 1024), 0, 1024 * 1024, 50 * 1024 * 1024);
  fs.closeSync(fd);

  await page.locator('#file').setInputFiles(bigFile);
  await expect(page.locator('#err')).toContainText(/50\s*MB|exceeds/i);
});

test('TC-005: Verify maximum batch upload limit of five files', async ({ page }) => {
  await openMode(page, 'b');
  const sixFiles = Array.from({ length: 6 }, (_, i) =>
    createTempFile(`limit-${i + 1}.txt`, `File ${i + 1} content. `.repeat(10))
  );

  await page.locator('#file').setInputFiles(sixFiles);
  await expect(page.locator('#err')).toContainText(/maximum 5 files|5 files/i);
});

test('TC-008 & TC-042: Verify compression result stats and processing details', async ({ page }) => {
  await openMode(page, 'c');
  const text = 'Repeated compression metrics check. '.repeat(30);
  const filePath = createTempFile('stats-check.txt', text);

  await page.locator('#file').setInputFiles(filePath);
  await page.locator('#go').click();

  await expect(page.locator('#v-result')).toBeVisible({ timeout: 20000 });
  await expect(page.locator('#stats')).toContainText(/Original/i);
  await expect(page.locator('#stats')).toContainText(/Compressed/i);
  await expect(page.locator('#stats')).toContainText(/Space saved/i);
});

test('TC-009: Verify compression of a file with repetitive content', async ({ page }) => {
  await openMode(page, 'c');
  const repFile = createTempFile('repetitive.txt', 'A'.repeat(4000));

  await page.locator('#file').setInputFiles(repFile);
  await page.locator('#go').click();

  await expect(page.locator('#v-result')).toBeVisible({ timeout: 20000 });
  await expect(page.locator('#rTitle')).toHaveText(/compressed/i);
});

test('TC-011 & TC-013: Verify five-file batch compression and .zip output generation', async ({ page }) => {
  await openMode(page, 'b');
  const fiveFiles = Array.from({ length: 5 }, (_, i) =>
    createTempFile(`batch5-${i + 1}.txt`, `Batch five item ${i + 1} repeated. `.repeat(12))
  );

  await page.locator('#file').setInputFiles(fiveFiles);
  await expect(page.locator('#batchList li')).toHaveCount(5);
  await page.locator('#go').click();

  await expect(page.locator('#v-result')).toBeVisible({ timeout: 25000 });
  await expect(page.locator('#rTitle')).toContainText(/batch compressed \(5 files\)/i);

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#dl').click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/\.zip$/i);
});

test('TC-012: Verify batch compression with an invalid file (0-byte file)', async ({ page }) => {
  await openMode(page, 'b');
  const valid1 = createTempFile('b-valid1.txt', 'Valid batch content one. '.repeat(10));
  const valid2 = createTempFile('b-valid2.txt', 'Valid batch content two. '.repeat(10));
  const emptyBad = createTempFile('b-empty.txt', '');

  await page.locator('#file').setInputFiles([valid1, valid2, emptyBad]);
  await expect(page.locator('#err')).toContainText(/empty|0\s*B/i);
});

test('TC-015 & TC-016: Verify .zip batch decompression and round-trip integrity', async ({ page }) => {
  const originalText = 'Exact round-trip integrity check across compress and decompress! '.repeat(25);
  const sourceFile = createTempFile('integrity-source.txt', originalText);

  // Compress single file first
  await openMode(page, 'c');
  await page.locator('#file').setInputFiles(sourceFile);
  await page.locator('#go').click();
  await expect(page.locator('#v-result')).toBeVisible({ timeout: 20000 });

  const [hufDl] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#dl').click(),
  ]);
  const hufPath = path.join(tmpDir, hufDl.suggestedFilename());
  await hufDl.saveAs(hufPath);

  // Decompress .huf and check restored content (TC-016)
  await openMode(page, 'd');
  await page.locator('#file').setInputFiles(hufPath);
  await page.locator('#go').click();
  await expect(page.locator('#v-result')).toBeVisible({ timeout: 20000 });

  const [restoredDl] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#dl').click(),
  ]);
  const restoredPath = path.join(tmpDir, restoredDl.suggestedFilename());
  await restoredDl.saveAs(restoredPath);
  expect(fs.readFileSync(restoredPath, 'utf8')).toBe(originalText);

  // Bundle .huf into a .zip and test .zip decompression (TC-015)
  const zip = new JSZip();
  zip.file(path.basename(hufPath), fs.readFileSync(hufPath));
  const zipBuf = await zip.generateAsync({ type: 'uint8array' });
  const zipPath = path.join(tmpDir, 'bundle.zip');
  fs.writeFileSync(zipPath, zipBuf);

  await openMode(page, 'd');
  await page.locator('#file').setInputFiles(zipPath);
  await page.locator('#go').click();
  await expect(page.locator('#v-result')).toBeVisible({ timeout: 20000 });
  await expect(page.locator('#rTitle')).toHaveText(/restored/i);
});

test('TC-018, TC-019 & TC-020: Verify default profile, profile switching, and compression', async ({ page }) => {
  await openMode(page, 'c');
  const filePath = createTempFile('profile-test.txt', 'Testing lossless profile execution. '.repeat(20));
  await page.locator('#file').setInputFiles(filePath);
  await expect(page.locator('#chosen')).toBeVisible();

  await expect(page.locator('.lvl[data-lvl="recommended"]')).toHaveClass(/active/);

  await page.locator('.lvl[data-lvl="extreme"]').click();
  await expect(page.locator('.lvl[data-lvl="extreme"]')).toHaveClass(/active/);

  await page.locator('.lvl[data-lvl="lossless"]').click();
  await expect(page.locator('.lvl[data-lvl="lossless"]')).toHaveClass(/active/);

  await page.locator('#go').click();

  await expect(page.locator('#v-result')).toBeVisible({ timeout: 20000 });
  await expect(page.locator('#rTitle')).toHaveText(/compressed/i);
});

test('TC-021, TC-022, TC-023, TC-024 & TC-045: Encryption validation, wrong & right passwords', async ({ page }) => {
  const payload = 'Confidential HuffPress test payload. '.repeat(20);
  const filePath = createTempFile('encrypted-doc.txt', payload);

  // Missing password check (TC-022)
  await openMode(page, 'c');
  await page.locator('#file').setInputFiles(filePath);
  await page.locator('#encCheck').check();
  await page.locator('#go').click();
  await expect(page.locator('#err')).toContainText(/at least 6 characters|password/i);

  // Valid password encryption (TC-021)
  await page.locator('#encPass').fill('Secret#123');
  await page.locator('#go').click();
  await expect(page.locator('#v-result')).toBeVisible({ timeout: 20000 });

  const [dl] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#dl').click(),
  ]);
  const encFilePath = path.join(tmpDir, dl.suggestedFilename());
  await dl.saveAs(encFilePath);

  // Wrong password on decryption (TC-024 & TC-045)
  await openMode(page, 'd');
  await page.locator('#file').setInputFiles(encFilePath);
  await page.locator('#encPass').fill('WrongPass999');
  await page.locator('#go').click();
  await expect(page.locator('#err')).toContainText(/incorrect password|corrupted/i, { timeout: 15000 });

  // Correct password on decryption (TC-023)
  await page.locator('#encPass').fill('Secret#123');
  await page.locator('#go').click();
  await expect(page.locator('#v-result')).toBeVisible({ timeout: 20000 });
  await expect(page.locator('#rTitle')).toHaveText(/restored/i);
});

test('TC-043, TC-044 & TC-046: Error handling for corrupted archive and recovery', async ({ page }) => {
  await openMode(page, 'd');
  const badArchive = createTempFile('bad-archive.huf', 'CORRUPT_DATA_STREAM_XYZ');
  await page.locator('#file').setInputFiles(badArchive);
  await page.locator('#go').click();
  await expect(page.locator('#err')).toContainText(/not a valid HuffPress|corrupted|invalid/i, { timeout: 15000 });

  // Recovery with valid file
  await openMode(page, 'c');
  const goodFile = createTempFile('after-error.txt', 'Healthy recovery after bad archive. '.repeat(20));
  await page.locator('#file').setInputFiles(goodFile);
  await page.locator('#go').click();
  await expect(page.locator('#v-result')).toBeVisible({ timeout: 20000 });
  await expect(page.locator('#rTitle')).toHaveText(/compressed/i);
});