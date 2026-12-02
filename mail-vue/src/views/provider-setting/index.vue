<template>
  <div class="provider-page">
    <div class="settings-card">
      <div class="card-title">{{ $t('providerIntegration') }}</div>
      <div class="card-content">
        <div class="setting-item">
          <div class="provider-label">
            <span>{{ $t('brevo') }}</span>
            <small>{{ brevoConnected ? $t('connected') : $t('notConnected') }}</small>
          </div>
          <div class="provider-actions">
            <el-select v-model="brevoDomain" size="small" class="provider-domain-select" :placeholder="$t('oauthDomain')">
              <el-option v-for="item in settingStore.domainList" :key="item" :label="item" :value="item" />
            </el-select>
            <el-button size="small" :loading="brevoConnecting" @click="connectBrevo">
              {{ brevoConnected ? $t('reconnect') : $t('connect') }}
            </el-button>
            <el-button v-if="brevoConnected" size="small" @click="disconnectBrevo">{{ $t('disconnect') }}</el-button>
          </div>
        </div>
        <div class="setting-item">
          <div class="provider-label">
            <span>{{ $t('resend') }}</span>
            <small>{{ resendConnected ? $t('connected') : $t('notConnected') }}</small>
          </div>
          <div class="provider-actions">
            <el-select v-model="resendDomain" size="small" class="provider-domain-select" :placeholder="$t('oauthDomain')">
              <el-option v-for="item in settingStore.domainList" :key="item" :label="item" :value="item" />
            </el-select>
            <el-button size="small" :loading="resendConnecting" @click="connectResend">
              {{ resendConnected ? $t('reconnect') : $t('connect') }}
            </el-button>
            <el-button v-if="resendConnected" size="small" @click="disconnectResend">{{ $t('disconnect') }}</el-button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, ref } from 'vue'
import { useSettingStore } from '@/store/setting.js'
import { brevoOAuthDisconnect, brevoOAuthFinish, brevoOAuthStart, resendOAuthDisconnect, resendOAuthFinish, resendOAuthStart, settingQuery } from '@/request/setting.js'
import { useI18n } from 'vue-i18n'

const { t } = useI18n()
const settingStore = useSettingStore()
const resendConnecting = ref(false)
const brevoConnecting = ref(false)
const resendDomain = ref(settingStore.domainList[0] || '')
const brevoDomain = ref(settingStore.domainList[0] || '')
const resendDomains = ref([])
const brevoDomains = ref([])

let resendPopupMonitor = null
let brevoPopupMonitor = null

const resendDomainValue = computed(() => resendDomain.value.replace(/^@/, ''))
const brevoDomainValue = computed(() => brevoDomain.value.replace(/^@/, ''))
const resendConnected = computed(() => resendDomains.value.includes(resendDomainValue.value))
const brevoConnected = computed(() => brevoDomains.value.includes(brevoDomainValue.value))

loadSetting()

onBeforeUnmount(() => {
  if (resendPopupMonitor) window.clearInterval(resendPopupMonitor)
  if (brevoPopupMonitor) window.clearInterval(brevoPopupMonitor)
})

async function loadSetting() {
  const setting = await settingQuery()
  settingStore.settings = setting
  settingStore.domainList = setting.domainList || []
  resendDomains.value = Array.isArray(setting.resendDomains) ? setting.resendDomains : []
  brevoDomains.value = Array.isArray(setting.brevoDomains) ? setting.brevoDomains : []
  if (!settingStore.domainList.includes(resendDomain.value)) resendDomain.value = settingStore.domainList[0] || ''
  if (!settingStore.domainList.includes(brevoDomain.value)) brevoDomain.value = settingStore.domainList[0] || ''
}

async function connectResend() {
  if (resendConnecting.value) return
  if (!resendDomainValue.value) return ElMessage.error(t('selectDomainFirst'))
  const popup = window.open('about:blank', 'cloud-mail-resend-oauth', 'popup,width=560,height=720')
  if (!popup) return ElMessage.error(t('popupBlocked'))
  resendConnecting.value = true
  const onMessage = async event => {
    if (event.origin !== window.location.origin || event.source !== popup || event.data?.type !== 'cloud-mail-resend-oauth') return
    window.removeEventListener('message', onMessage)
    if (resendPopupMonitor) window.clearInterval(resendPopupMonitor)
    resendConnecting.value = false
    popup.close()
    try {
      await resendOAuthFinish(event.data.code, event.data.state)
      await loadSetting()
      ElMessage.success(t('providerConnected', { provider: 'Resend' }))
    } catch {
      ElMessage.error(t('providerConnectFailed', { provider: 'Resend' }))
    }
  }
  window.addEventListener('message', onMessage)
  resendPopupMonitor = window.setInterval(() => {
    if (!popup.closed) return
    window.removeEventListener('message', onMessage)
    window.clearInterval(resendPopupMonitor)
    resendPopupMonitor = null
    resendConnecting.value = false
  }, 500)
  try {
    const { authorizationUrl } = await resendOAuthStart(resendDomainValue.value)
    popup.location.href = authorizationUrl
  } catch {
    window.removeEventListener('message', onMessage)
    if (resendPopupMonitor) window.clearInterval(resendPopupMonitor)
    resendConnecting.value = false
    popup.close()
  }
}

async function connectBrevo() {
  if (brevoConnecting.value) return
  if (!brevoDomainValue.value) return ElMessage.error(t('selectDomainFirst'))
  const popup = window.open('about:blank', 'cloud-mail-brevo-oauth', 'popup,width=560,height=720')
  if (!popup) return ElMessage.error(t('popupBlocked'))
  brevoConnecting.value = true
  const onMessage = async event => {
    if (event.origin !== window.location.origin || event.source !== popup || event.data?.type !== 'cloud-mail-brevo-oauth') return
    window.removeEventListener('message', onMessage)
    if (brevoPopupMonitor) window.clearInterval(brevoPopupMonitor)
    brevoConnecting.value = false
    popup.close()
    try {
      await brevoOAuthFinish(event.data.code, event.data.state, event.data.error)
      await loadSetting()
      ElMessage.success(t('providerConnected', { provider: 'Brevo' }))
    } catch {
      ElMessage.error(t('providerConnectFailed', { provider: 'Brevo' }))
    }
  }
  window.addEventListener('message', onMessage)
  brevoPopupMonitor = window.setInterval(() => {
    if (!popup.closed) return
    window.removeEventListener('message', onMessage)
    window.clearInterval(brevoPopupMonitor)
    brevoPopupMonitor = null
    brevoConnecting.value = false
  }, 500)
  try {
    const { authorizationUrl } = await brevoOAuthStart(brevoDomainValue.value)
    popup.location.href = authorizationUrl
  } catch {
    window.removeEventListener('message', onMessage)
    if (brevoPopupMonitor) window.clearInterval(brevoPopupMonitor)
    brevoConnecting.value = false
    popup.close()
  }
}

async function disconnectResend() {
  if (!resendDomainValue.value) return ElMessage.error(t('selectDomainFirst'))
  await resendOAuthDisconnect(resendDomainValue.value)
  await loadSetting()
}

async function disconnectBrevo() {
  if (!brevoDomainValue.value) return ElMessage.error(t('selectDomainFirst'))
  await brevoOAuthDisconnect(brevoDomainValue.value)
  await loadSetting()
}
</script>

<style scoped lang="scss">
.provider-page {
  padding: 20px;
}
.settings-card {
  background-color: var(--el-bg-color);
  border-radius: 6px;
  border: 1px solid var(--el-border-color);
  overflow: hidden;
  max-width: 900px;
}
.card-title {
  font-size: 15px;
  font-weight: bold;
  padding: 15px 20px 12px;
  border-bottom: 1px solid var(--el-border-color);
}
.card-content {
  padding: 20px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.setting-item {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 10px;
  > div:last-child {
    display: flex;
    justify-content: flex-end;
    gap: 6px;
    flex-wrap: wrap;
  }
}
.provider-label {
  display: flex;
  flex-direction: column;
  gap: 3px;
  small {
    color: var(--el-text-color-secondary);
    font-size: 11px;
  }
}
.provider-domain-select {
  width: 170px;
}
</style>
