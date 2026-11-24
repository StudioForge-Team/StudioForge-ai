import { useEffect, useState } from "react";

function initials(name: string): string {
  const clean = name.trim();
  if (!clean || clean.toLowerCase() === "anonymous") return "?";
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

/** One avatar shape for the account view and every leaderboard row. */
export function Avatar({
  src,
  name,
  size = 32,
  className = "",
}: {
  src?: string | null;
  name?: string;
  size?: number;
  className?: string;
}) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  if (!src || failed) {
    return (
      <span
        className={`sf-avatar sf-avatar-fallback ${className}`}
        style={{ width: size, height: size, fontSize: Math.max(9, Math.round(size * 0.34)) }}
        aria-hidden="true"
      >
        {initials(name ?? "")}
      </span>
    );
  }

  return (
    <img
      className={`sf-avatar ${className}`}
      src={src}
      width={size}
      height={size}
      alt=""
      loading="lazy"
      referrerPolicy="no-referrer"
      style={{ width: size, height: size }}
      onError={() => setFailed(true)}
    />
  );
}
