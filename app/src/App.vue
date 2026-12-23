<template>
  <div class="app-root">
    <AppNavbar v-if="!['landing', 'admin', 'arch-preview', 'payment', 'prompts'].includes(String(route.name || ''))" />
    <router-view />
    <section v-if="showMaintenanceScreen" class="global-maintenance" role="alert" aria-live="assertive">
      <div class="global-maintenance-panel">
        <span class="global-maintenance-mark" aria-hidden="true">!</span>
        <p class="global-maintenance-eyebrow">WALANGX SYSTEM</p>
        <h1>系统维护中</h1>
        <p class="global-maintenance-message">{{ maintenance.message || '系统正在升级维护，请稍后再试。' }}</p>
        <p v-if="maintenance.expectedResumeAt" class="global-maintenance-resume">预计恢复：{{ maintenance.expectedResumeAt }}</p>
      </div>
    </section>
    <ToastNotify ref="toastRef" :in-workbench="route.name === 'arch-preview'" />
    <AppDialog ref="dialogRef" />
  </div>
</template>

<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import AppNavbar from './components/AppNavbar.vue'
import ToastNotify from './components/ToastNotify.vue'
import AppDialog from './components/AppDialog.vue'
import { authenticatedFetch, hasStoredSession } from './utils/authSession.js'
import { applyDraftQueryPreview } from './utils/uiThemeClient.js'
import { isDesktopStudio } from './utils/desktopStudio.js'
import { installFeedback, feedback } from './utils/feedbackSound.js'
let releaseFeedback

function applyPreviewTheme() {
  const value = new URLSearchParams(window.location.search).get('theme')
  if (value === 'light' || value === 'dark') document.documentElement.setAttribute('data-theme', value)
}

const toastRef = ref(null)
const dialogRef = ref(null)
const route = useRoute()
const maintenance = ref({ enabled: false, message: '', expectedResumeAt: null })
const maintenanceAdmin = ref(false)
// 管理员身份判定完成前不展示维护屏，避免管理员进站时闪现
const maintenanceAdminCheck = ref(!hasStoredSession())
let maintenanceTimer = null

const showMaintenanceScreen = computed(() => (
  maintenance.value.enabled && maintenanceAdminCheck.value && !maintenanceAdmin.value
))

async function loadMaintenanceStatus() {
  try {
    const response = await fetch('/api/system/maintenance', { cache: 'no-store' })
    if (!response.ok) return
    const next = await response.json()
    maintenance.value = {
      enabled: next.enabled === true,
      message: String(next.message || ''),
      expectedResumeAt: next.expectedResumeAt || null,
    }
  } catch {}
}

async function loadMaintenanceAdmin() {
  if (!hasStoredSession()) { maintenanceAdminCheck.value = true; return }
  try {
    const response = await authenticatedFetch('/auth/me')
    if (!response.ok) return
    const user = await response.json()
    maintenanceAdmin.value = Array.isArray(user?.roles) && user.roles.includes('admin')
  } catch {}
  finally { maintenanceAdminCheck.value = true }
}

watch(() => `${route.query.uiDraft || ''}:${route.query.theme || ''}`, () => { applyDraftQueryPreview(); applyPreviewTheme() })

onMounted(() => {
  releaseFeedback=installFeedback()
  applyDraftQueryPreview()
  applyPreviewTheme()
  if (isDesktopStudio) return
  void loadMaintenanceStatus()
  void loadMaintenanceAdmin()
  maintenanceTimer = window.setInterval(loadMaintenanceStatus, 30_000)
})

onUnmounted(() => {
  releaseFeedback?.()
  if (maintenanceTimer) window.clearInterval(maintenanceTimer)
})

if (typeof window !== 'undefined') {
  window.addEventListener('app-toast', (e) => {
    toastRef.value?.addToast(e.detail.message, e.detail.type, e.detail.duration)
  })
}

if (typeof window !== 'undefined') {
  window.$dialog = (opts) => {
    feedback('open')
    return dialogRef.value?.showDialog(opts)
  }
  window.$toast = (message, type = 'info', duration = 3000) => {
    window.dispatchEvent(new CustomEvent('app-toast', { detail: { message, type, duration } }))
  }
}
</script>

<style>
.global-maintenance{position:fixed;inset:0;z-index:12000;display:grid;place-items:center;padding:28px;background:#090b10;color:#f5f7fb;font-family:Inter,"Noto Sans SC",system-ui,sans-serif;isolation:isolate}
.global-maintenance::before{content:"";position:absolute;inset:0;pointer-events:none;background:linear-gradient(rgba(80,126,222,.11) 1px,transparent 1px),linear-gradient(90deg,rgba(80,126,222,.11) 1px,transparent 1px);background-size:32px 32px;mask-image:radial-gradient(circle at center,black,transparent 75%)}
.global-maintenance-panel{position:relative;z-index:1;width:min(460px,100%);padding:42px 38px;border:1px solid rgba(126,162,255,.26);border-radius:12px;background:rgba(18,22,31,.96);box-shadow:0 30px 90px rgba(0,0,0,.55),inset 0 1px 0 rgba(255,255,255,.07);text-align:center}
.global-maintenance-mark{display:grid;place-items:center;width:42px;height:42px;margin:0 auto 18px;border:1px solid rgba(121,163,255,.55);border-radius:50%;background:rgba(50,99,208,.18);color:#a9c4ff;font-size:23px;font-weight:800}
.global-maintenance-eyebrow{margin:0 0 9px;color:#8caeff;font-size:11px;font-weight:750;letter-spacing:1.6px}.global-maintenance h1{margin:0;color:#fff;font-size:28px;line-height:1.25;letter-spacing:0}.global-maintenance-message{margin:16px 0 0;color:#c4cad7;font-size:14px;line-height:1.8}.global-maintenance-resume{margin:12px 0 0;color:#8fa1be;font-size:12px}
</style>
