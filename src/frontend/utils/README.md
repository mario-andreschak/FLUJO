# Frontend Utilities

This directory contains utility functions and hooks for the frontend.

## Theme Context

For direct access to the theme, you can use the `useTheme` hook from the ThemeContext:

```tsx
import { useTheme } from '@/frontend/contexts/ThemeContext';

function UseDarkTheme() {
  const { setMode } = useTheme();
  
  return <button onClick={() => setMode('dark')}>Dark</button>;
}
```

## CSS Variables

The application defines the following CSS variables for theme-aware styling:

### Light Theme (default)
```css
--background: #FFFFFF;
--foreground: #2C3E50;
--paper-background: #F5F6FA;
--text-secondary: #7F8C8D;
```

### Dark Theme
```css
--background: #2C3E50;
--foreground: #ECF0F1;
--paper-background: #34495E;
--text-secondary: #BDC3C7;
```

These variables are automatically applied based on the current theme.
