// Browser checks against the built app in ./dist. Uses an installed Chromium when CHROMIUM_PATH is set.
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { chromium } from 'playwright'

const root = join(import.meta.dirname, 'dist')
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' }
const server = createServer(async (req, res) => {
  const pathname = new URL(req.url, 'http://x').pathname
  const path = pathname === '/' ? '/index.html' : pathname
  try {
    const body = await readFile(join(root, path))
    res.writeHead(200, { 'content-type': types[extname(path)] ?? 'application/octet-stream' })
    res.end(body)
  } catch {
    res.writeHead(404)
    res.end()
  }
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const url = `http://127.0.0.1:${server.address().port}/`

const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {})
const page = await browser.newPage({ viewport: { width: 1000, height: 900 } })
const pageErrors = []
page.on('pageerror', (error) => pageErrors.push(error.message))

const results = []
async function check(name, fn) {
  try {
    const detail = await fn()
    results.push({ name, ok: true, detail })
  } catch (error) {
    results.push({ name, ok: false, detail: error.message.split('\n')[0] })
  }
}
function expectEqual(actual, expected, label) {
  if (actual !== expected) throw new Error(`${label}: expected ${expected}, got ${actual}`)
  return `${label} = ${actual}`
}
const style = (locator, prop) => locator.evaluate((el, p) => getComputedStyle(el)[p], prop)
const smoke = () => page.evaluate(() => window.__smoke)

await page.goto(url)
const composer = page.getByPlaceholder('Ask Macey')
await composer.waitFor()

await check('streams reasoning, a mapped tool line and text, then asks for approval', async () => {
  await composer.fill('Book Ava tomorrow')
  await composer.press('Enter')
  await page.getByRole('button', { name: 'Approve', exact: true }).waitFor({ timeout: 10000 })
  await page.getByText('Found 3 free slots').waitFor()
  await page.getByText('Creates a 30-minute appointment.').waitFor()
  const thought = await page.getByText(/^Thought/).count()
  if (thought === 0) throw new Error('no reasoning trigger')
  return 'approval card, tool line and reasoning visible'
})

await check('Approve sends an approval response through useChat and the transport', async () => {
  await page.getByRole('button', { name: 'Approve', exact: true }).click()
  await page.getByText('Booked appointment SIM-1042.').waitFor({ timeout: 10000 })
  const { approvals, sent } = await smoke()
  expectEqual(JSON.stringify(approvals), JSON.stringify([{ id: 'approval-book', approved: true }]), 'onToolApproval')
  const lastAssistant = sent.at(-1).at(-1)
  const book = lastAssistant.parts.find((part) => part.type === 'tool-bookAppointment')
  expectEqual(`${book.state}/${book.approval.approved}`, 'approval-responded/true', 'transport received')
  await page.getByText('Booking policy').waitFor()
  await page.getByText('Clinic handbook').waitFor()
  return 'approval-responded reached the transport; sources rendered'
})

await check('host card in [data-chat-slot] keeps host font-size, colour and element styles', async () => {
  const card = page.getByTestId('host-card')
  const inSlot = await card.evaluate((el) => Boolean(el.closest('[data-chat-slot]')))
  if (!inSlot) throw new Error('host card is not inside [data-chat-slot]')
  const input = page.getByTestId('host-input')
  return [
    expectEqual(await style(card, 'fontSize'), '13px', 'card font-size'),
    expectEqual(await style(card, 'color'), 'rgb(22, 24, 27)', 'card colour'),
    expectEqual(await style(input, 'height'), '38px', 'host input height'),
    expectEqual(await style(input, 'borderTopLeftRadius'), '10px', 'host input radius'),
  ].join('; ')
})

await check('host element defaults (button, textarea) do not restyle package controls', async () => {
  const trigger = page.getByRole('button', { name: /^Thought/ })
  return [
    expectEqual(await style(trigger, 'borderTopWidth'), '0px', 'reasoning trigger border'),
    expectEqual(await style(trigger, 'backgroundColor'), 'rgba(0, 0, 0, 0)', 'reasoning trigger background'),
    expectEqual(await style(composer, 'borderTopWidth'), '0px', 'composer textarea border'),
  ].join('; ')
})

await check('package text uses the mapped --chat-fg', async () => {
  const text = page.getByText('Booked appointment SIM-1042.')
  const token = await page.getByTestId('chat-root').evaluate((el) => getComputedStyle(el).getPropertyValue('--chat-fg').trim())
  return [
    expectEqual(token, '#16181b', '--chat-fg'),
    expectEqual(await style(text, 'color'), 'rgb(22, 24, 27)', 'message colour'),
    expectEqual(await style(text, 'fontFamily'), 'system-ui, sans-serif', 'message font (mapped --chat-font-sans)'),
  ].join('; ')
})

await check('host type scale (--chat-text-md: 13px rem) applies to message body, composer and tool line', async () => {
  return [
    expectEqual(await style(page.getByText('Booked appointment SIM-1042.'), 'fontSize'), '13px', 'message body'),
    expectEqual(await style(composer, 'fontSize'), '13px', 'composer textarea'),
    expectEqual(await style(page.getByText('Found 3 free slots'), 'fontSize'), '13px', 'tool status line'),
  ].join('; ')
})

await check('host textarea:focus box-shadow does not reach the composer', async () => {
  await composer.focus()
  return expectEqual(await style(composer, 'boxShadow'), 'none', 'focused composer box-shadow')
})

await check('setInputFiles adds a file part to the sent user message', async () => {
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
    'base64',
  )
  await page.locator('input[type=file]').setInputFiles({ name: 'photo.png', mimeType: 'image/png', buffer: png })
  await composer.fill('Photo attached')
  await page.waitForTimeout(200)
  await composer.press('Enter')
  await page.getByText('Got 1 file.').waitFor({ timeout: 10000 })
  const { sent } = await smoke()
  const user = sent.at(-1).at(-1)
  const file = user.parts.find((part) => part.type === 'file')
  if (!file) throw new Error('no file part in the sent message')
  expectEqual(file.mediaType, 'image/png', 'mediaType')
  if (!file.url.startsWith('data:image/png;base64,')) throw new Error(`unexpected url ${file.url.slice(0, 30)}`)
  await page.locator('img[alt="photo.png"]').waitFor()
  return 'file part image/png (data URL), thumbnail rendered'
})

await check('ref.addFiles adds a file part to the sent user message', async () => {
  await page.evaluate(() => {
    const pdf = new File(['%PDF-1.4'], 'referral.pdf', { type: 'application/pdf' })
    const text = new File(['hi'], 'notes.txt', { type: 'text/plain' })
    window.__smoke.addFiles([pdf, text])
  })
  await page.getByRole('button', { name: 'Remove referral.pdf' }).waitFor()
  if ((await page.getByText('notes.txt').count()) !== 0) throw new Error('notes.txt passed the accept check')
  await composer.fill('Referral attached')
  await composer.press('Enter')
  await page.getByText('Got 1 file.').nth(1).waitFor({ timeout: 10000 })
  const { sent } = await smoke()
  const file = sent.at(-1).at(-1).parts.find((part) => part.type === 'file')
  if (!file) throw new Error('no file part in the sent message')
  expectEqual(file.mediaType, 'application/pdf', 'mediaType')
  return `file part ${file.mediaType} (${file.filename}); text/plain rejected by accept`
})

await check('switching data-theme restyles chat and popovers', async () => {
  const text = page.getByText('Booked appointment SIM-1042.')
  const popoverBg = async () => {
    await page.getByRole('button', { name: 'Model' }).click()
    const popover = page.getByTestId('model-popover')
    await popover.waitFor()
    const inRoot = await popover.evaluate((el) => Boolean(el.closest('[data-testid=chat-root]')))
    const bg = await style(popover, 'backgroundColor')
    await page.keyboard.press('Escape')
    await popover.waitFor({ state: 'detached' })
    return { bg, inRoot }
  }
  const before = { text: await style(text, 'color'), ...(await popoverBg()) }
  await page.getByRole('button', { name: 'Dark' }).click()
  const after = { text: await style(text, 'color'), ...(await popoverBg()) }
  if (!before.inRoot || !after.inRoot) throw new Error('popover did not portal into ChatRoot')
  return [
    expectEqual(before.text, 'rgb(22, 24, 27)', 'host text'),
    expectEqual(before.bg, 'rgb(255, 255, 255)', 'host popover'),
    expectEqual(after.text, 'rgb(242, 242, 242)', 'dark text'),
    expectEqual(after.bg, 'rgb(44, 44, 44)', 'dark popover'),
  ].join('; ')
})

await page.screenshot({ path: join(import.meta.dirname, 'smoke-dark.png'), fullPage: true })
await page.getByRole('button', { name: 'Host' }).click()
await page.waitForTimeout(400)
await page.screenshot({ path: join(import.meta.dirname, 'smoke-host.png'), fullPage: true })

await browser.close()
server.close()
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.name}\n     ${r.detail}`)
if (pageErrors.length) console.log(`page errors:\n${pageErrors.join('\n')}`)
process.exit(results.every((r) => r.ok) && pageErrors.length === 0 ? 0 : 1)
