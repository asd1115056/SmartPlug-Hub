const tokenModal = document.getElementById('tokenModal')
const tokenModalInput = document.getElementById('tokenModalInput')
const tokenModalMsg = document.getElementById('tokenModalMsg')
const tokenModalSubmit = document.getElementById('tokenModalSubmit')

let prompting = false

export function promptToken(msg, isError = false) {
  // Concurrent 403 replies must never share the same token submission.
  if (prompting) return Promise.resolve(null)
  prompting = true
  return new Promise(resolve => {
    const modal = bootstrap.Modal.getOrCreateInstance(tokenModal)

    tokenModalMsg.textContent = msg
    tokenModalMsg.className = `small mb-2 ${isError ? 'text-danger' : 'text-muted'}`
    tokenModalInput.value = ''
    tokenModalInput.classList.toggle('is-invalid', isError)

    let confirmedValue = null

    const submit = () => {
      const val = tokenModalInput.value.trim()
      if (!val) return
      confirmedValue = val
      modal.hide()
    }

    tokenModalInput.onkeydown = e => { if (e.key === 'Enter') submit() }
    tokenModalSubmit.onclick = submit
    // Resolve after fully hidden so the next show() doesn't collide with the close animation
    tokenModal.addEventListener('hidden.bs.modal', () => resolve(confirmedValue), { once: true })
    tokenModal.addEventListener('shown.bs.modal', () => tokenModalInput.focus(), { once: true })

    modal.show()
  }).finally(() => {
    prompting = false
    tokenModalInput.value = ''
    tokenModalInput.onkeydown = tokenModalSubmit.onclick = null
  })
}
