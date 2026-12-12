import { createTheme } from "@mui/material/styles";
import type { ThemeConfig } from "antd";

// One palette drives both libraries, so the few Ant Design components
// (DatePicker, Steps, Table) look native next to MUI.
export const palette = {
  paper: "#F5F7FA",
  surface: "#FFFFFF",
  ink: "#13203A",
  inkSoft: "#4A5873",
  line: "#DCE2EB",
  action: "#2340C8", // cobalt: things you can press
  flow: "#0E8A7E", // teal: value that has unlocked
  flowSoft: "#D5EEEA",
  claimed: "#8FA3BD",
  locked: "#E6EBF2",
  cliff: "#C98A00", // amber: cliffs, pending, attention
  cliffSoft: "#FBF1D6",
  danger: "#C2413A",
} as const;

export const fonts = {
  ui: '"Manrope Variable", "Manrope", system-ui, -apple-system, "Segoe UI", sans-serif',
  data: '"IBM Plex Mono", ui-monospace, "SFMono-Regular", Menlo, monospace',
};

export const muiTheme = createTheme({
  palette: {
    mode: "light",
    primary: { main: palette.action, contrastText: "#fff" },
    secondary: { main: palette.flow, contrastText: "#fff" },
    warning: { main: palette.cliff },
    error: { main: palette.danger },
    success: { main: palette.flow },
    background: { default: palette.paper, paper: palette.surface },
    text: { primary: palette.ink, secondary: palette.inkSoft },
    divider: palette.line,
  },
  shape: { borderRadius: 10 },
  typography: {
    fontFamily: fonts.ui,
    // Scale ~1.25 (major third) from a 15px body.
    fontSize: 14,
    h1: { fontSize: "2.35rem", fontWeight: 750, letterSpacing: "-0.025em", lineHeight: 1.12 },
    h2: { fontSize: "1.85rem", fontWeight: 720, letterSpacing: "-0.02em", lineHeight: 1.18 },
    h3: { fontSize: "1.45rem", fontWeight: 700, letterSpacing: "-0.015em", lineHeight: 1.25 },
    h4: { fontSize: "1.17rem", fontWeight: 700, letterSpacing: "-0.01em" },
    h5: { fontSize: "1rem", fontWeight: 700 },
    h6: { fontSize: "0.94rem", fontWeight: 700 },
    body1: { fontSize: "0.94rem", lineHeight: 1.6 },
    body2: { fontSize: "0.86rem", lineHeight: 1.55 },
    button: { textTransform: "none", fontWeight: 650, letterSpacing: 0 },
    overline: { textTransform: "none", letterSpacing: 0, fontWeight: 600 },
  },
  components: {
    MuiButton: {
      defaultProps: { disableElevation: true },
      styleOverrides: {
        root: { borderRadius: 8, paddingInline: 16 },
        sizeLarge: { paddingBlock: 10, fontSize: "0.96rem" },
      },
    },
    MuiPaper: {
      defaultProps: { elevation: 0 },
      styleOverrides: { root: { backgroundImage: "none" }, outlined: { borderColor: palette.line } },
    },
    MuiTextField: { defaultProps: { fullWidth: true, size: "medium" } },
    MuiOutlinedInput: { styleOverrides: { root: { background: palette.surface } } },
    MuiChip: { styleOverrides: { root: { fontWeight: 600, borderRadius: 6 } } },
    MuiTooltip: { defaultProps: { arrow: true } },
    MuiButtonBase: { defaultProps: { disableRipple: false } },
    MuiCssBaseline: {
      styleOverrides: {
        ":focus-visible": { outline: `2px solid ${palette.action}`, outlineOffset: 2 },
      },
    },
  },
});

export const antdTheme: ThemeConfig = {
  token: {
    colorPrimary: palette.action,
    colorSuccess: palette.flow,
    colorWarning: palette.cliff,
    colorError: palette.danger,
    colorText: palette.ink,
    colorTextSecondary: palette.inkSoft,
    colorBorder: palette.line,
    colorBgContainer: palette.surface,
    borderRadius: 8,
    controlHeight: 44,
    fontFamily: fonts.ui,
    fontSize: 14,
  },
  components: {
    Table: { headerBg: palette.paper, headerColor: palette.inkSoft, rowHoverBg: "#F0F3F9" },
    Steps: { dotSize: 10 },
  },
};
