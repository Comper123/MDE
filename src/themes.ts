export const themes = {
  dark: { label: 'MDE тёмная', dark: true },
  light: { label: 'MDE светлая', dark: false },
  'ayu-dark': { label: 'Ayu Dark', dark: true },
  'ayu-mirage': { label: 'Ayu Mirage', dark: true },
  'ayu-light': { label: 'Ayu Light', dark: false },
}

export type ThemeId = keyof typeof themes
export const themeIds = Object.keys(themes) as ThemeId[]
export const themeStorageKey = 'mde-theme'

export function readTheme(): ThemeId {
  const saved = localStorage.getItem(themeStorageKey)
  return saved && Object.hasOwn(themes, saved) ? saved as ThemeId : 'dark'
}
