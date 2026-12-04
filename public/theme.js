export const THEMES = Object.freeze(['system', 'light', 'dark']);

// Anything but "light" or "dark" means follow the system.
export function parseTheme(value) {
  return value === 'light' || value === 'dark' ? value : 'system';
}

function apply(theme) {
  const root = document.documentElement;
  if (theme === 'system') delete root.dataset.theme;
  else root.dataset.theme = theme;
  try {
    if (theme === 'system') localStorage.removeItem('theme');
    else localStorage.setItem('theme', theme);
  } catch {
    // Storage blocked: the theme still applies for this visit.
  }
}

export function wireThemePicker(group) {
  const buttons = [...group.querySelectorAll('button[data-theme-option]')];
  const show = (theme) => {
    for (const b of buttons)
      b.setAttribute('aria-pressed', String(b.dataset.themeOption === theme));
  };
  let saved = null;
  try {
    saved = localStorage.getItem('theme');
  } catch {
    // Storage blocked.
  }
  show(parseTheme(saved));
  for (const b of buttons) {
    b.addEventListener('click', () => {
      const theme = parseTheme(b.dataset.themeOption);
      apply(theme);
      show(theme);
    });
  }
  // Another tab changed the theme.
  window.addEventListener('storage', (event) => {
    if (event.key !== 'theme') return;
    const theme = parseTheme(event.newValue);
    apply(theme);
    show(theme);
  });
}
