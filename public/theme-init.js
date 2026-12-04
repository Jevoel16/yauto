// Runs before first paint so a saved theme never flashes the other one.
try {
  const saved = localStorage.getItem('theme');
  if (saved === 'light' || saved === 'dark') document.documentElement.dataset.theme = saved;
} catch {
  // Storage blocked: follow the system theme.
}
