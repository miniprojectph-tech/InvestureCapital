"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import Link from "next/link";
import { ChevronDown, User as UserIcon, LogOut, Sun, Moon } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { mockUser } from "@/lib/mock-data";
import { NotificationBell } from "./NotificationBell";
import { Avatar } from "./Avatar";
import { useUserState } from "@/lib/useUserState";
import { setAdminTheme, useAdminTheme, type AdminTheme } from "@/lib/adminTheme";

type TopHeaderProps = {
  title: string;
  subtitle?: string;
};

export function TopHeader({ title, subtitle }: TopHeaderProps) {
  const { user, demoMode, signOut } = useAuth();
  const router = useRouter();
  const onAdmin = usePathname().startsWith("/admin");
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  const displayUser = user ?? mockUser;
  const { state: me } = useUserState();
  const photo = me?.profile?.photoURL ?? null;
  const name = displayUser.name;
  const email = "email" in displayUser ? displayUser.email : "";

  useEffect(() => {
    if (!menuOpen) return;
    function onClick(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    }
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, [menuOpen]);

  async function handleLogout() {
    setMenuOpen(false);
    await signOut();
    router.push("/login");
  }

  return (
    <div className="flex justify-between items-center pb-4 mb-5 border-b border-border">
      <div className="min-w-0">
        <p
          className="text-text m-0 truncate"
          style={{
            fontFamily: "var(--font-display)",
            fontWeight: 400,
            fontSize: "20px",
            fontVariationSettings: '"opsz" 144, "SOFT" 30',
            letterSpacing: "-0.01em",
          }}
        >
          {title}
        </p>
        {subtitle && (
          <p className="text-[11px] text-text-muted mt-1 m-0 truncate">{subtitle}</p>
        )}
      </div>
      <div className="flex items-center gap-3 shrink-0">
        {demoMode && (
          <span className="text-[9px] font-medium bg-blue/15 text-blue px-2 py-0.5 rounded-full">
            Demo
          </span>
        )}
        {onAdmin && <ThemeSwitch />}
        <NotificationBell />
        <div className="relative" ref={menuRef}>
          <button
            onClick={() => setMenuOpen((o) => !o)}
            className="flex items-center gap-1.5 hover:opacity-80 transition"
            aria-label="Account menu"
          >
            <Avatar src={photo} name={name} email={email} id={user?.uid ?? name} size={28} ring="ring-1 ring-blue/20" />
            <ChevronDown className="w-3 h-3 text-text-subtle" />
          </button>
          {menuOpen && (
            <div className="absolute right-0 top-full mt-2 bg-card border border-border rounded-lg p-1 min-w-[200px] shadow-xl shadow-black/40 z-30">
              <div className="px-3 py-2 border-b border-border">
                <p className="text-[12px] font-medium m-0 truncate">{name}</p>
                {email && (
                  <p className="text-[10px] text-text-subtle mt-0.5 m-0 truncate">{email}</p>
                )}
              </div>
              <Link
                href="/profile"
                onClick={() => setMenuOpen(false)}
                className="flex items-center gap-2 px-3 py-2 text-[12px] text-text hover:bg-card-elev rounded-md transition"
              >
                <UserIcon className="w-3.5 h-3.5" /> Profile
              </Link>
              <button
                onClick={handleLogout}
                className="w-full flex items-center gap-2 px-3 py-2 text-[12px] text-red hover:bg-red/10 rounded-md transition"
              >
                <LogOut className="w-3.5 h-3.5" /> {demoMode ? "Back to login" : "Sign out"}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/** Admin pages only: Day (light) or Night (dark), remembered on this device. */
function ThemeSwitch() {
  const theme = useAdminTheme();
  const opt = (t: AdminTheme, label: string, Icon: typeof Sun) => (
    <button
      type="button"
      onClick={() => setAdminTheme(t)}
      aria-pressed={theme === t}
      aria-label={`${label} mode`}
      className={`inline-flex items-center gap-1 h-6 px-2 rounded-full text-[11px] transition ${theme === t ? "bg-gold text-gold-dark font-medium" : "text-text-muted hover:text-text"}`}
    >
      <Icon className="w-3.5 h-3.5" /><span className="max-sm:hidden">{label}</span>
    </button>
  );
  return (
    <div className="inline-flex items-center p-0.5 rounded-full bg-card-elev border border-border-strong" role="group" aria-label="Page colours">
      {opt("day", "Day", Sun)}
      {opt("night", "Night", Moon)}
    </div>
  );
}
