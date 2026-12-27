// Run before styles load to avoid a dark flash on a light page.
(() => {
  const root = document.documentElement
  const key = 'smartplug-theme'
  try {
    if (localStorage.getItem(key) === 'light') root.dataset.bsTheme = 'light'
  } catch { /* storage disabled */ }

  document.addEventListener('DOMContentLoaded', () => {
    const button = document.getElementById('theme-toggle')
    function sync() {
      const dark = root.dataset.bsTheme === 'dark'
      button.title = dark ? 'Switch to light mode' : 'Switch to dark mode'
      button.setAttribute('aria-label', button.title)
      button.innerHTML = dark ? '<i class="bi bi-sun"></i>' : '<i class="bi bi-moon"></i>'
    }
    button.addEventListener('click', () => {
      root.dataset.bsTheme = root.dataset.bsTheme === 'dark' ? 'light' : 'dark'
      try { localStorage.setItem(key, root.dataset.bsTheme) } catch { /* per page only */ }
      sync()
    })
    sync()
  })
})()
