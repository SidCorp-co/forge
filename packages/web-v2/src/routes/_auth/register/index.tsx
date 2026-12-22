import { createFileRoute } from "@tanstack/react-router";
import { Banner } from '@/design';
import { AuthShell } from '@/features/auth/components/auth-shell';
import { RegisterForm } from '@/features/auth/register-form';
import { productCopy } from '@/lib/i18n/product-copy';
import { Link, useSearchParams } from "@/lib/navigation/router";

const t = productCopy();

function RegisterPage() {
  const params = useSearchParams();
  const invitationToken = params.get('token') ?? '';

  return (
    <AuthShell
      title={t('auth.register.title')}
      footer={
        <>
          {t('auth.register.haveAccount')}{' '}
          <Link href="/login" className="text-link font-semibold">
            {t('auth.register.signIn')}
          </Link>
        </>
      }
    >
      {invitationToken ? (
        <RegisterForm invitationToken={invitationToken} presetEmail={params.get('email') ?? ''} />
      ) : (
        <Banner tone="info">{t('auth.register.byInvitation')}</Banner>
      )}
    </AuthShell>
  );
}

export const Route = createFileRoute("/_auth/register/")({ component: RegisterPage });
