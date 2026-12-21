'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';

export default function LoginPage() {
  const [mode, setMode] = useState<'login' | 'forgot' | 'code'>('login');
  const [code, setCode] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [isLoading, setIsLoading] = useState(false);

  // Two-step sign-in (Shiloh 12/10): an account with an authenticator still owes the 6-digit code
  // after the password. A session left at that step (the tab was closed) comes back to it.
  async function owesCode(): Promise<boolean> {
    const { data } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    return data?.currentLevel === 'aal1' && data?.nextLevel === 'aal2';
  }

  useEffect(() => {
    void (async () => {
      if (await owesCode()) {
        const { data } = await supabase.auth.getUser();
        setEmail(data.user?.email ?? '');
        setMode('code');
      }
    })();
  }, []);

  async function verifyCode() {
    setError('');
    setIsLoading(true);
    const { data: factors } = await supabase.auth.mfa.listFactors();
    const factor = factors?.totp?.[0];
    if (!factor) {
      setIsLoading(false);
      setError('No authenticator is set up on this account.');
      return;
    }
    const { error: vErr } = await supabase.auth.mfa.challengeAndVerify({ factorId: factor.id, code: code.trim() });
    if (vErr) {
      setIsLoading(false);
      setError('That code didn’t work. Enter the newest code from your authenticator app.');
      return;
    }
    const { data } = await supabase.auth.getUser();
    await afterSignIn((data.user?.email || email).trim().toLowerCase());
  }

  async function login() {
    const cleanEmail = email.trim().toLowerCase();

    setError('');
    setMessage('');
    setIsLoading(true);

    try {
      const { error: authError } = await supabase.auth.signInWithPassword({
        email: cleanEmail,
        password,
      });

      if (authError) {
        setIsLoading(false);
        setError(authError.message || 'Invalid email or password');
        return;
      }

      if (await owesCode()) {
        setIsLoading(false);
        setMode('code');
        return;
      }
      await afterSignIn(cleanEmail);
    } catch (err) {
      setIsLoading(false);
      setError(
        err instanceof Error
          ? err.message
          : 'Something went wrong during login. Please try again.',
      );
    }
  }

  async function afterSignIn(cleanEmail: string) {
    try {
      const { data: roleData, error: roleError } = await supabase
        .from('user_roles')
        .select('role, approved, access_status, account_id')
        .eq('user_email', cleanEmail)
        .maybeSingle();

      if (roleError) {
        setIsLoading(false);
        setError(`Login succeeded, but access check failed: ${roleError.message}`);
        return;
      }

      if (!roleData) {
        await supabase.auth.signOut();
        setIsLoading(false);
        setError('Login succeeded, but no platform access profile was found.');
        return;
      }

      if (roleData.approved !== true) {
        await supabase.auth.signOut();
        setIsLoading(false);
        setError('Your access has not been approved yet.');
        return;
      }

      if ((roleData.access_status || 'Active') !== 'Active') {
        await supabase.auth.signOut();
        setIsLoading(false);
        setError(`Your access is ${roleData.access_status || 'not active'}.`);
        return;
      }

      const target =
        roleData.role === 'admin'
          ? '/admin'
          : roleData.role === 'shop'
            ? '/jobs' // shops land on their own (RLS-scoped) jobs ledger
            : roleData.role === 'carrier'
              ? '/claims'
              : '/';

      // Hard navigation (not router.replace) so Safari sends the freshly-set
      // Supabase auth cookie to the middleware on the next request. A soft
      // client navigation drops the just-written cookie in Safari, so the
      // middleware sees no session and bounces back to /login ("nothing happens").
      window.location.assign(target);
    } catch (err) {
      setIsLoading(false);
      setError(
        err instanceof Error
          ? err.message
          : 'Something went wrong during login. Please try again.',
      );
    }
  }

  async function sendPasswordReset() {
    const cleanEmail = email.trim().toLowerCase();

    setError('');
    setMessage('');

    if (!cleanEmail) {
      setError('Enter your email address first.');
      return;
    }

    setIsLoading(true);

    const { error: resetError } = await supabase.auth.resetPasswordForEmail(cleanEmail, {
      redirectTo: 'https://repair-network.vercel.app/set-password',
    });

    setIsLoading(false);

    if (resetError) {
      setError(resetError.message || 'Could not send reset email.');
      return;
    }

    setMessage('Password reset email sent. Check your inbox.');
  }

  return (
    <div className="fixed inset-0 z-[9999] min-h-screen overflow-hidden bg-slate-950">
      <img
        src="/login-bg.png"
        alt=""
        className="absolute inset-0 h-full w-full scale-[1.02] object-cover opacity-90 blur-[3px]"
      />

      <div className="absolute inset-0 bg-slate-950/45" />
      <div className="absolute inset-0 bg-[radial-gradient(circle_at_center,rgba(34,211,238,0.18),transparent_48%)]" />

      <div className="relative z-10 flex min-h-screen items-center justify-center px-4 py-10">
        <div className="w-full max-w-md rounded-3xl border border-white/70 bg-white/95 p-8 shadow-[0_40px_120px_rgba(0,0,0,0.65)] backdrop-blur-2xl">
          <div className="mb-7 text-center">
            <div className="mx-auto mb-4 h-1.5 w-16 rounded-full bg-brand-300 shadow-[0_0_24px_rgba(34,211,238,0.65)]" />

            <h1 className="text-2xl font-semibold tracking-tight text-slate-950">
              GlasWeld Repair Network
            </h1>

            <p className="mt-2 text-sm leading-6 text-slate-600">
              {mode === 'login'
                ? 'Secure access to claims, jobs, and repair network tools.'
                : 'Enter your email and we will send a secure reset link.'}
            </p>
          </div>

          {mode === 'code' ? (
            <div className="space-y-4">
              <p className="text-center text-sm text-slate-600">
                Two-step sign-in: enter the 6-digit code from your authenticator app.
              </p>
              <input
                className="w-full rounded-xl border border-slate-300 bg-white p-3.5 text-center text-lg tracking-[0.4em] text-slate-900 outline-none transition focus:border-brand-500 focus:ring-4 focus:ring-brand-100"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                autoFocus
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && code.length === 6) void verifyCode();
                }}
              />
              <button
                className="w-full rounded-xl bg-slate-950 py-3.5 text-sm font-semibold text-white shadow-lg shadow-slate-950/30 transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
                onClick={() => void verifyCode()}
                disabled={isLoading || code.length !== 6}
              >
                {isLoading ? 'Verifying...' : 'Verify'}
              </button>
              {error ? (
                <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-center text-sm font-medium text-rose-700">
                  {error}
                </div>
              ) : null}
              <div className="text-center text-sm">
                <button
                  type="button"
                  onClick={async () => {
                    await supabase.auth.signOut();
                    setCode('');
                    setError('');
                    setMode('login');
                  }}
                  className="font-semibold text-brand-700 hover:underline"
                >
                  Use a different account
                </button>
              </div>
            </div>
          ) : (
          <div className="space-y-4">
            <input
              className="w-full rounded-xl border border-slate-300 bg-white p-3.5 text-sm text-slate-900 placeholder:text-slate-400 outline-none transition focus:border-brand-500 focus:ring-4 focus:ring-brand-100"
              placeholder="Email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />

            {mode === 'login' ? (
              <input
                className="w-full rounded-xl border border-slate-300 bg-white p-3.5 text-sm text-slate-900 placeholder:text-slate-400 outline-none transition focus:border-brand-500 focus:ring-4 focus:ring-brand-100"
                placeholder="Password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void login();
                }}
              />
            ) : null}

            <button
              className="w-full rounded-xl bg-slate-950 py-3.5 text-sm font-semibold text-white shadow-lg shadow-slate-950/30 transition hover:-translate-y-0.5 hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
              onClick={() => (mode === 'login' ? void login() : void sendPasswordReset())}
              disabled={isLoading}
            >
              {isLoading
                ? mode === 'login'
                  ? 'Logging in...'
                  : 'Sending...'
                : mode === 'login'
                  ? 'Login'
                  : 'Send Reset Link'}
            </button>

            {error ? (
              <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-center text-sm font-medium text-rose-700">
                {error}
              </div>
            ) : null}

            {message ? (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-center text-sm font-medium text-emerald-700">
                {message}
              </div>
            ) : null}

            <div className="text-center text-sm">
              {mode === 'login' ? (
                <button
                  type="button"
                  onClick={() => {
                    setError('');
                    setMessage('');
                    setMode('forgot');
                  }}
                  className="font-semibold text-brand-700 hover:underline"
                >
                  Forgot password?
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setError('');
                    setMessage('');
                    setMode('login');
                  }}
                  className="font-semibold text-brand-700 hover:underline"
                >
                  Back to login
                </button>
              )}
            </div>

            <div className="border-t border-slate-200 pt-4 text-center text-sm text-slate-500">
              Need access?{' '}
              <Link
                href="/request-access"
                className="font-semibold text-brand-700 hover:underline"
              >
                Request it here
              </Link>
              <div className="mt-2 text-xs text-slate-400">
                This is the Repair Network. For Rex Pro Coach,{' '}
                <a href="/rex/" className="font-semibold text-brand-700 hover:underline">
                  sign in here →
                </a>
              </div>
            </div>
          </div>
          )}
        </div>
      </div>
    </div>
  );
}
