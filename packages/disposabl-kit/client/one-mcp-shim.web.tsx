import type { CSSProperties, InputHTMLAttributes, ReactNode } from "react";

let openLinkDelegate: ((url: string) => void) | null = null;
export const setMcpOpenLinkDelegate = (fn: ((url: string) => void) | null) => { openLinkDelegate = fn; };
export const platform = "web" as const;

export const One = {
  platform,
  Platform: { OS: platform },
  Haptics: { selection: () => {}, impact: (_?: string) => {}, notification: (_?: string) => {} },
  Linking: {
    open: async (url: string) => {
      if (openLinkDelegate) openLinkDelegate(url);
      else if (typeof window !== "undefined") window.open(url, "_blank", "noopener,noreferrer");
    },
  },
  Clipboard: {
    setString: async (value: string) => {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) await navigator.clipboard.writeText(value);
    },
  },
};

export const Input = ({ onValueChange, onChange, ...rest }: InputHTMLAttributes<HTMLInputElement> & { onValueChange?: (value: string) => void }) => (
  <input {...rest} onChange={(e) => { onValueChange?.(e.target.value); onChange?.(e); }} />
);

export const Scroll = ({
  axis = "y", style, contentStyle, children,
}: {
  axis?: "x" | "y" | "both"; showsHorizontalScrollIndicator?: boolean; showsVerticalScrollIndicator?: boolean;
  style?: CSSProperties; contentStyle?: CSSProperties; children?: ReactNode;
}) => (
  <div style={{ overflowX: axis === "x" || axis === "both" ? "auto" : "hidden", overflowY: axis === "y" || axis === "both" ? "auto" : "hidden", ...style }}>
    {contentStyle ? <div style={contentStyle}>{children}</div> : children}
  </div>
);

export const SafeArea = { View: ({ children, style }: { children?: ReactNode; style?: CSSProperties }) => <div style={style}>{children}</div> };
export const Glass = ({ children, style, className }: { children?: ReactNode; style?: CSSProperties; className?: string; variant?: string; fallback?: string }) => (
  <div className={className} style={style}>{children}</div>
);
export const View = SafeArea.View;
export const Text = ({ children, style }: { children?: ReactNode; style?: CSSProperties }) => <span style={style}>{children}</span>;
export const Button = ({ children, onPress, onClick, style, disabled }: { children?: ReactNode; onPress?: () => void; onClick?: () => void; style?: CSSProperties; disabled?: boolean }) => (
  <button type="button" disabled={disabled} style={style} onClick={onPress ?? onClick}>{children}</button>
);
