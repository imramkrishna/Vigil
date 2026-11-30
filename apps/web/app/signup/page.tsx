"use client";

import { useState, type SubmitEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { LoaderCircle, Mail, User } from "lucide-react";
import { AuthDivider, AuthShell } from "@/components/auth/AuthShell";
import { GitHubSignInButton } from "@/components/auth/GitHubSignInButton";
import { useRedirectIfSignedIn } from "@/components/auth/useRedirectIfSignedIn";
import { Field, TextInput } from "@/components/ui/form";
import { Notice } from "@/components/ui/Notice";
import { PasswordInput } from "@/components/ui/PasswordInput";
import { VigilLoader } from "@/components/VigilLoader";
import { signUpEmail } from "@/lib/api";

export default function SignupPage() {
  const router = useRouter();
  const checkingSession = useRedirectIfSignedIn();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: SubmitEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await signUpEmail(name.trim(), email, password);
      setPassword("");
      router.replace("/dashboard");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create your workspace.");
    } finally {
      setSubmitting(false);
    }
  };

  if (checkingSession) {
    return <VigilLoader variant="fullscreen" label="Checking session…" className="bg-ink" />;
  }

  return (
    <AuthShell
      title="Create your workspace"
      subtitle="Start evaluating deployment failures in minutes."
      footer={
        <>
          Already have an account?{" "}
          <Link href="/login" className="font-medium text-fg-strong underline decoration-accent underline-offset-4">
            Log in
          </Link>
        </>
      }
    >
      <GitHubSignInButton disabled={submitting} onError={setError} />
      <AuthDivider />

      <form onSubmit={handleSubmit} className="space-y-4">
        <Field label="Full name" htmlFor="name" hint="Your workspace is named after you. You can invite your team later.">
          <TextInput
            id="name"
            icon={User}
            autoComplete="name"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Ada Lovelace"
            aria-describedby="name-hint"
          />
        </Field>
        <Field label="Work email" htmlFor="email">
          <TextInput
            id="email"
            type="email"
            icon={Mail}
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@company.com"
          />
        </Field>
        <Field label="Password" htmlFor="password" hint="At least 8 characters.">
          <PasswordInput
            id="password"
            autoComplete="new-password"
            required
            minLength={8}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-describedby="password-hint"
          />
        </Field>

        {error && <Notice tone="error">{error}</Notice>}

        <button type="submit" disabled={submitting} className="btn btn-primary btn-lg w-full">
          {submitting && <LoaderCircle className="h-4 w-4 animate-spin" />}
          {submitting ? "Creating workspace…" : "Create workspace"}
        </button>
      </form>
    </AuthShell>
  );
}
