import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
const require = createRequire('E:/Vel宇宙地图/app/server/package.json')
const { _electron: electron } = require('playwright')
const dataDir = await mkdtemp(join(tmpdir(), 'walangx-ui-probe-'))
console.log('dataDir', dataDir)
const env = { ...process.env, WALANGX_DESKTOP_DEV_DATA_DIR: dataDir, ELECTRON_ENABLE_LOGGING: '1' }
delete env.ELECTRON_RUN_AS_NODE
const app = await electron.launch({
  executablePath: 'E:/Vel宇宙地图/app/desktop/node_modules/electron/dist/electron.exe',
  args: ['E:/Vel宇宙地图/app/desktop'],
  env,
  timeout: 60000,
})
try {
  const page = await app.firstWindow({ timeout: 60000 })
  await page.waitForTimeout(4000)
  console.log('title', await page.title(), 'url', page.url())
  const text = await page.locator('body').innerText().catch(() => '')
  console.log('TEXT_START\n' + text.slice(0, 5000) + '\nTEXT_END')
  await page.screenshot({ path: join(tmpdir(), 'walangx-ui-probe.png'), fullPage: false })
  console.log('buttons', await page.locator('button').count(), 'textareas', await page.locator('textarea').count(), 'fileinputs', await page.locator('input[type=file]').count())
  if (text.includes('同意并启用')) {
    const boxes = page.locator('input[type=checkbox]')
    if (await boxes.count()) await boxes.first().check({ force: true }).catch(async () => { await boxes.first().click({ force: true }) })
    await page.waitForTimeout(300)
    await page.getByRole('button', { name: /同意并启用/ }).click({ timeout: 15000 })
    await page.waitForTimeout(5000)
    console.log('AFTER_ACCEPT title', await page.title(), 'url', page.url())
    console.log('AFTER_TEXT_START\n' + (await page.locator('body').innerText()).slice(0, 3500) + '\nAFTER_TEXT_END')
    await page.screenshot({ path: join(tmpdir(), 'walangx-ui-probe-after.png'), fullPage: false })
    console.log('FILES', JSON.stringify(await page.locator('input[type=file]').evaluateAll(els => els.map(e => ({ accept: e.accept, multiple: e.multiple, outer: e.outerHTML.slice(0, 220) })))))
    console.log('EDITABLES', JSON.stringify(await page.locator('[contenteditable="true"],textarea').evaluateAll(els => els.map(e => ({ tag: e.tagName, cls: e.className, ph: e.getAttribute('placeholder'), aria: e.getAttribute('aria-label'), text: (e.innerText || e.value || '').slice(0, 80) })))))
    console.log('BUTTONS', JSON.stringify(await page.locator('button').evaluateAll(els => els.filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 }).map(e => ({ text: (e.innerText || '').trim().slice(0, 40), aria: e.getAttribute('aria-label'), title: e.getAttribute('title'), cls: String(e.className).slice(0, 60) })).slice(0, 45))))
    const canvasButton = page.locator('button[aria-label="画布"]').first()
    console.log('CANVAS_BUTTON', await canvasButton.count())
    if (await canvasButton.count()) {
      await canvasButton.click()
      await page.waitForTimeout(3000)
      console.log('WORKSPACE title', await page.title(), 'url', page.url())
      console.log('WORKSPACE_TEXT\n' + (await page.locator('body').innerText()).slice(0, 2600))
      console.log('WORKSPACE_EDITABLES', JSON.stringify(await page.locator('[contenteditable="true"],textarea').evaluateAll(els => els.filter(e => e.getBoundingClientRect().width > 0).map(e => ({ tag: e.tagName, cls: String(e.className).slice(0,100), ph: e.getAttribute('placeholder'), aria: e.getAttribute('aria-label'), dataPh: e.getAttribute('data-placeholder') })))))
      console.log('WORKSPACE_BUTTONS', JSON.stringify(await page.locator('button').evaluateAll(els => els.filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && (e.getAttribute('aria-label') || e.className).toString().match(/发送|attach|附件|发送给|Agent|ch-send|composer/) }).map(e => ({ text: (e.innerText || '').trim().slice(0, 30), aria: e.getAttribute('aria-label'), title: e.getAttribute('title'), cls: String(e.className).slice(0, 80) })))))
      console.log('WORKSPACE_FILES', JSON.stringify(await page.locator('input[type=file]').evaluateAll(els => els.map(e => ({ cls: e.className, accept: e.accept, multiple: e.multiple })))))
      await page.screenshot({ path: join(tmpdir(), 'walangx-ui-probe-workspace.png'), fullPage: false })
      console.log('ORBS', await page.locator('.ws-dock-orb').count())
      if (await page.locator('.ws-dock-orb').count()) {
        await page.locator('.ws-dock-orb').first().click({ force: true })
        await page.waitForTimeout(1200)
        console.log('OPEN_TEXT\n' + (await page.locator('body').innerText()).slice(0, 3000))
        console.log('OPEN_EDITABLES', JSON.stringify(await page.locator('[contenteditable="true"],textarea').evaluateAll(els => els.filter(e => e.getBoundingClientRect().width > 0).map(e => ({ tag: e.tagName, cls: String(e.className).slice(0,100), ph: e.getAttribute('placeholder'), aria: e.getAttribute('aria-label'), dataPh: e.getAttribute('data-placeholder'), html: e.outerHTML.slice(0,260) })))))
        console.log('OPEN_BUTTONS', JSON.stringify(await page.locator('button').evaluateAll(els => els.filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && ((e.getAttribute('aria-label') || '') + ' ' + String(e.className)).match(/发送|attach|附件|Agent|send|composer/) }).map(e => ({ text: (e.innerText || '').trim().slice(0, 30), aria: e.getAttribute('aria-label'), title: e.getAttribute('title'), cls: String(e.className).slice(0, 100) })).slice(0,30))))
        console.log('OPEN_FILES', JSON.stringify(await page.locator('input[type=file]').evaluateAll(els => els.map(e => ({ cls: e.className, accept: e.accept, multiple: e.multiple })))))
        await page.screenshot({ path: join(tmpdir(), 'walangx-ui-probe-workspace-open.png'), fullPage: false })
      }
    }
  }
} finally {
  await app.close().catch(() => {})
}
