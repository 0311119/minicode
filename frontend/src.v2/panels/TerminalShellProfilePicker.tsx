import { useEffect, useRef, useState } from "react";
import { useI18n } from "../i18n";
import { ChevronDown } from "../lib/icons";
import {
  defaultTerminalShellProfiles,
  detectTerminalPlatform,
  type TerminalShellProfileName,
} from "../lib/terminal-shell-integration";

export function TerminalShellProfilePicker({
  disabled = false,
  platform,
  onSelectProfile,
}: {
  disabled?: boolean;
  platform?: string;
  onSelectProfile: (shell: TerminalShellProfileName) => void;
}) {
  const { t: tr } = useI18n();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const resolvedPlatform = platform ?? detectTerminalPlatform();
  const profiles = defaultTerminalShellProfiles(resolvedPlatform);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div ref={rootRef} style={{ position: "relative", display: "inline-flex" }}>
      <button
        type="button"
        className="mc-icon-button mc-icon-button-compact"
        aria-label={tr("选择终端配置")}
        title={tr("选择终端配置")}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((prev) => !prev)}
      >
        <ChevronDown size={13} />
      </button>
      {open && (
        <div
          role="menu"
          aria-label={tr("选择终端配置")}
          style={{
            position: "absolute",
            top: "calc(100% + 4px)",
            left: 0,
            minWidth: 140,
            zIndex: 40,
            padding: 4,
            borderRadius: 6,
            border: "1px solid var(--border-subtle)",
            background: "var(--surface-elevated, var(--surface-page))",
            boxShadow: "var(--shadow-md)",
            display: "flex",
            flexDirection: "column",
            gap: 2,
          }}
        >
          {profiles.map((profile) => (
            <button
              key={profile.id}
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onSelectProfile(profile.shell);
              }}
              style={{
                display: "flex",
                alignItems: "center",
                width: "100%",
                padding: "5px 8px",
                border: "none",
                borderRadius: 4,
                background: "transparent",
                color: "var(--text-primary)",
                fontFamily: "var(--font-ui)",
                fontSize: "var(--text-xs)",
                textAlign: "left",
                cursor: "pointer",
              }}
            >
              {profile.shell === "system" ? tr("默认 Shell") : profile.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
