/* global window,document */
const element = id => document.getElementById(id)
const api = window.corvori
const host = window.launcher
const message = text => {
  element('message').textContent = text
}
window.addEventListener('unhandledrejection', event => message(event.reason.message))
host.listen(async state => {
  const busy = !!state.stage
  message(state.message || state.stage || 'Choose where to run your workspace.')
  element('local').textContent = state.recovery
    ? 'Retry with sharing off'
    : state.retry
    ? 'Retry on this computer'
    : 'Use this computer'
  element('choice').hidden = busy || state.settings
  element('settings').hidden = busy || !state.settings
  element('cancel').hidden = !state.cancel || busy
  element('address').value = state.destination ?? ''
  element('connect').textContent = state.destination
    ? 'Connect to server again'
    : 'Connect to a server'
  if (state.settings) await settings()
})
async function settings() {
  const info = await api.info()
  message('Corvori Desktop ' + info.version + ' · ' + info.dataDir)
  element('choice').hidden = true
  element('settings').hidden = false
  for (const key of ['tray', 'login', 'minimized']) {
    const input = element(key)
    input.checked = info[key]
    input.onchange = async () => {
      try {
        await api.preference(key, input.checked)
      } catch (error) {
        input.checked = !input.checked
        message(error.message)
      }
    }
  }
}
element('local').onclick = () => host.connect()
element('server').onsubmit = event => {
  event.preventDefault()
  host.connect(element('address').value)
}
element('preferences').onclick = settings
element('change').onclick = () => api.changeServer()
element('folder').onclick = () => api.folder()
element('check').onclick = async () => {
  message('Checking for updates…')
  const result = await api.check()
  message(result.available ? 'Version ' + result.latest + ' available' : 'Up to date')
  if (result.available) await api.update()
}
element('cancel').onclick = () => host.close()
element('quit').onclick = () => host.quit()
