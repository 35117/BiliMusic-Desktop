for (const block of document.querySelectorAll('[data-copy-command]')) {
  const command = block.querySelector('code')
  const button = block.querySelector('button')
  const status = block.querySelector('[role="status"]')
  let reset

  button.addEventListener('click', async () => {
    status.textContent = ''
    try {
      await navigator.clipboard.writeText(command.textContent.trim())
      button.textContent = '已复制'
      status.textContent = '已复制命令。'
    } catch {
      const selection = window.getSelection()
      const range = document.createRange()
      range.selectNodeContents(command)
      selection.removeAllRanges()
      selection.addRange(range)
      button.textContent = '请手动复制'
      status.textContent = '已选中命令，请手动复制。'
    }
    clearTimeout(reset)
    reset = setTimeout(() => {
      button.textContent = '复制命令'
      status.textContent = ''
    }, 3000)
  })
}
