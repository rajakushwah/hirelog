import { Link } from "react-router-dom";
import { Crown, LockSimple } from "@phosphor-icons/react";
import { PRO_PATH, useBilling } from "../billing";

export function ProBadge({ small }: { small?: boolean }) {
  return (
    <span className={`pro-badge${small ? " sm" : ""}`}>
      <Crown size={small ? 11 : 13} weight="fill" /> Pro
    </span>
  );
}

export function UpgradeCard({ title, text, compact }: { title: string; text: string; compact?: boolean }) {
  const { data } = useBilling();
  return (
    <div className={`upgrade-card${compact ? " compact" : ""}`}>
      <span className="upgrade-icon"><LockSimple size={compact ? 18 : 22} weight="bold" /></span>
      <span className="grow">
        <strong>{title}</strong>
        <span className="small">{text}</span>
      </span>
      <Link className="btn btn-primary" to={PRO_PATH}>
        <Crown size={18} weight="fill" /> Upgrade{data ? ` · ₹${data.price_inr}/mo` : ""}
      </Link>
    </div>
  );
}
