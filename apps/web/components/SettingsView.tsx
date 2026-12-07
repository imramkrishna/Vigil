"use client";

import { useState } from "react";
import {
  CircleCheck,
  CircleDashed,
  Cloud,
  Flame,
  LoaderCircle,
  Rocket,
  Terminal,
  Triangle,
  User,
  Zap,
} from "lucide-react";
import { GitHubIcon } from "@/components/Icons";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { Notice } from "@/components/ui/Notice";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { connectGitHubAccount, type AuthUser } from "@/lib/api";
import { IntegrationsSettingsPanel } from "./ops/IntegrationsSettingsPanel";

import type { IntegrationProvider } from "@/types/vigil";

type Section = "profile" | IntegrationProvider;

const SECTIONS = [
  { value: "profile" as const, label: "Profile", icon: User },
  { value: "gcp" as const, label: "Google Cloud", icon: Cloud },
  { value: "vercel" as const, label: "Vercel", icon: Triangle },
  { value: "render" as const, label: "Render", icon: Rocket },
  { value: "aws" as const, label: "AWS Lambda", icon: Zap },
  { value: "cloudflare" as const, label: "Cloudflare", icon: Flame },
  { value: "ssh" as const, label: "VPS (SSH)", icon: Terminal },
];

const ROLE_LABEL: Record<AuthUser["role"], string> = {
  admin: "Admin",
  lead: "Lead",
  responder: "Responder",
  viewer: "Viewer",
};

export function SettingsView({ user }: { user: AuthUser }) {
  const [section, setSection] = useState<Section>("profile");

  return (
    <div className="space-y-6">
      <SegmentedControl
        label="Settings section"
        options={SECTIONS}
        value={section}
        onChange={setSection}
        className="w-fit"
      />
      {section === "profile" ? (
        <ProfileSection user={user} />
      ) : (
        <IntegrationsSettingsPanel key={section} provider={section} />
      )}
    </div>
  );
}

function ProfileSection({ user }: { user: AuthUser }) {
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const connected = Boolean(user.githubConnected);

  const connectGitHub = async () => {
    setConnecting(true);
    setError(null);
    try {
      await connectGitHubAccount();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't start GitHub authorization.");
      setConnecting(false);
    }
  };

  const details = [
    { label: "Name", value: user.name || "—" },
    { label: "Email", value: user.email },
    { label: "Workspace", value: user.orgName },
  ];

  return (
    <div className="space-y-5">
      <Card title="Profile" description="Your account in this workspace." icon={User}>
        <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
          {details.map(({ label, value }) => (
            <div key={label} className="min-w-0">
              <dt className="text-[12.5px] text-subtle">{label}</dt>
              <dd className="mt-1 truncate text-[14px] text-fg" title={value}>
                {value}
              </dd>
            </div>
          ))}
          <div>
            <dt className="text-[12.5px] text-subtle">Role</dt>
            <dd className="mt-1">
              <Badge tone="accent">{ROLE_LABEL[user.role]}</Badge>
            </dd>
          </div>
        </dl>
      </Card>

      <Card
        title="GitHub"
        description="Lets Vigil read commits and diffs from your private repositories."
        icon={GitHubIcon}
      >
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 items-center gap-3">
            <Badge
              tone={connected ? "success" : "neutral"}
              icon={connected ? CircleCheck : CircleDashed}
            >
              {connected ? "Connected" : "Not connected"}
            </Badge>
            <p className="text-[13px] text-subtle">
              {connected
                ? "Public and private repositories are readable."
                : "Public repositories work without connecting."}
            </p>
          </div>
          <button
            type="button"
            onClick={connectGitHub}
            disabled={connecting}
            className={`btn shrink-0 ${connected ? "btn-outline" : "btn-primary"}`}
          >
            {connecting ? (
              <LoaderCircle className="h-4 w-4 animate-spin" />
            ) : (
              <GitHubIcon className="h-4 w-4" />
            )}
            {connecting ? "Redirecting…" : connected ? "Reconnect" : "Connect GitHub"}
          </button>
        </div>
        {error && (
          <Notice tone="error" className="mt-4">
            {error}
          </Notice>
        )}
      </Card>
    </div>
  );
}
