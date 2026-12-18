import type { CSSProperties, InputHTMLAttributes, ReactNode } from "react";

let openLinkDelegate: ((url: string) => void) | null = null;

export function setMcpOpenLinkDelegate(fn: ((url: string) => void) | null) {
  openLinkDelegate = fn;
}

export const One = {
  Platform: { OS: "web" as const },
  Haptics: {
    selection: () => {},
    impact: (_style?: string) => {},
    notification: (_type?: string) => {},
  },
  Linking: {
    open: async (url: string) => {
      if (openLinkDelegate) {
        openLinkDelegate(url);
      } else if (typeof window !== "undefined") {
        window.open(url, "_blank", "noopener,noreferrer");
      }
    },
  },
  Clipboard: {
    setString: async (value: string) => {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
      }
    },
  },
};

export function Input({
  onValueChange,
  onChange,
  ...rest
}: InputHTMLAttributes<HTMLInputElement> & {
  onValueChange?: (value: string) => void;
}) {
  return (
    <input
      {...rest}
      onChange={(event) => {
        onValueChange?.(event.target.value);
        onChange?.(event);
      }}
    />
  );
}

export function Scroll({
  axis = "y",
  showsHorizontalScrollIndicator: _h,
  showsVerticalScrollIndicator: _v,
  style,
  contentStyle,
  children,
}: {
  axis?: "x" | "y" | "both";
  showsHorizontalScrollIndicator?: boolean;
  showsVerticalScrollIndicator?: boolean;
  style?: CSSProperties;
  contentStyle?: CSSProperties;
  children?: ReactNode;
}) {
  const overflowX = axis === "x" || axis === "both" ? "auto" : "hidden";
  const overflowY = axis === "y" || axis === "both" ? "auto" : "hidden";
  return (
    <div style={{ overflowX, overflowY, ...style }}>
      {contentStyle ? <div style={contentStyle}>{children}</div> : children}
    </div>
  );
}

export const SafeArea = {
  View: ({ children, style }: { children?: ReactNode; style?: CSSProperties }) => (
    <div style={style}>{children}</div>
  ),
};

export function View({ children, style }: { children?: ReactNode; style?: CSSProperties }) {
  return <div style={style}>{children}</div>;
}

export function Text({ children, style }: { children?: ReactNode; style?: CSSProperties }) {
  return <span style={style}>{children}</span>;
}

export function Button({
  children,
  onPress,
  onClick,
  style,
  disabled,
}: {
  children?: ReactNode;
  onPress?: () => void;
  onClick?: () => void;
  style?: CSSProperties;
  disabled?: boolean;
}) {
  return (
    <button type="button" disabled={disabled} style={style} onClick={onPress ?? onClick}>
      {children}
    </button>
  );
}
