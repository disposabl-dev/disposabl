import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type InputHTMLAttributes,
  type ReactNode,
} from "react";

let openLinkDelegate: ((url: string) => void) | null = null;
export const setMcpOpenLinkDelegate = (fn: ((url: string) => void) | null) => { openLinkDelegate = fn; };
export const platform = "web" as const;

export function useUserScheme() {
  const dark =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches;
  return { setting: "system" as const, value: (dark ? "dark" : "light") as "light" | "dark", set: (_: string) => {} };
}

export function useWindowSize() {
  return {
    width: typeof window !== "undefined" ? window.innerWidth : 800,
    height: typeof window !== "undefined" ? window.innerHeight : 600,
  };
}

export function useKeyboardValues() {
  return { height: 0, progress: 0, visible: 0 };
}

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

const MenuCtx = createContext<{ open: boolean; setOpen: (v: boolean) => void }>({ open: false, setOpen: () => {} });
const RadioCtx = createContext<{ value: string; onValueChange?: (v: string) => void }>({ value: "" });
const CheckedCtx = createContext<boolean>(false);

function MenuRoot({ children }: { children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open || typeof document === "undefined") return;
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);
  return (
    <MenuCtx.Provider value={{ open, setOpen }}>
      <div ref={rootRef} style={{ position: "relative", display: "inline-flex" }}>
        {children}
      </div>
    </MenuCtx.Provider>
  );
}

export const Menu = {
  Root: MenuRoot,
  Trigger: ({ children, onClick, ...rest }: ButtonHTMLAttributes<HTMLButtonElement>) => {
    const { open, setOpen } = useContext(MenuCtx);
    return (
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        {...rest}
        onClick={(e) => {
          setOpen(!open);
          onClick?.(e);
        }}
      >
        {children}
      </button>
    );
  },
  Popup: ({
    children,
    className,
    style,
    align = "start",
    side = "bottom",
    sideOffset = 6,
  }: {
    children?: ReactNode;
    className?: string;
    style?: CSSProperties;
    align?: "start" | "center" | "end";
    side?: "top" | "bottom";
    sideOffset?: number;
  }) => {
    const { open } = useContext(MenuCtx);
    if (!open) return null;
    const pos: CSSProperties = {
      position: "absolute",
      zIndex: 80,
      ...(side === "top" ? { bottom: `calc(100% + ${sideOffset}px)` } : { top: `calc(100% + ${sideOffset}px)` }),
      ...(align === "end" ? { right: 0 } : { left: 0 }),
      ...style,
    };
    return (
      <div role="menu" className={className} style={pos}>
        {children}
      </div>
    );
  },
  Group: ({ children }: { children?: ReactNode }) => <div role="group">{children}</div>,
  GroupLabel: ({ children, className, style }: { children?: ReactNode; className?: string; style?: CSSProperties }) => (
    <div className={className} style={style}>{children}</div>
  ),
  Separator: ({ className, style }: { className?: string; style?: CSSProperties }) => (
    <div role="separator" className={className} style={style} />
  ),
  ItemIcon: ({ children }: { children?: ReactNode; ios?: unknown }) => <>{children}</>,
  Item: ({ children, className, style, onClick }: { children?: ReactNode; className?: string; style?: CSSProperties; onClick?: () => void }) => {
    const { setOpen } = useContext(MenuCtx);
    return (
      <button type="button" role="menuitem" className={className} style={style} onClick={() => { onClick?.(); setOpen(false); }}>
        {children}
      </button>
    );
  },
  CheckboxItem: ({
    children,
    className,
    style,
    checked = false,
    closeOnClick = true,
    onCheckedChange,
  }: {
    children?: ReactNode;
    className?: string;
    style?: CSSProperties;
    checked?: boolean;
    closeOnClick?: boolean;
    onCheckedChange?: (next: boolean) => void;
  }) => {
    const { setOpen } = useContext(MenuCtx);
    return (
      <CheckedCtx.Provider value={checked}>
        <button
          type="button"
          role="menuitemcheckbox"
          aria-checked={checked}
          className={className}
          style={style}
          onClick={() => {
            onCheckedChange?.(!checked);
            if (closeOnClick) setOpen(false);
          }}
        >
          {children}
        </button>
      </CheckedCtx.Provider>
    );
  },
  CheckboxItemIndicator: ({ children }: { children?: ReactNode }) => (useContext(CheckedCtx) ? <>{children}</> : null),
  RadioGroup: ({ children, value, onValueChange }: { children?: ReactNode; value: string; onValueChange?: (v: string) => void }) => (
    <RadioCtx.Provider value={{ value, onValueChange }}>{children}</RadioCtx.Provider>
  ),
  RadioItem: ({
    children,
    className,
    style,
    value,
    closeOnClick = true,
  }: {
    children?: ReactNode;
    className?: string;
    style?: CSSProperties;
    value: string;
    closeOnClick?: boolean;
  }) => {
    const { setOpen } = useContext(MenuCtx);
    const radio = useContext(RadioCtx);
    const checked = radio.value === value;
    return (
      <CheckedCtx.Provider value={checked}>
        <button
          type="button"
          role="menuitemradio"
          aria-checked={checked}
          className={className}
          style={style}
          onClick={() => {
            radio.onValueChange?.(value);
            if (closeOnClick) setOpen(false);
          }}
        >
          {children}
        </button>
      </CheckedCtx.Provider>
    );
  },
  RadioItemIndicator: ({ children }: { children?: ReactNode }) => (useContext(CheckedCtx) ? <>{children}</> : null),
};
