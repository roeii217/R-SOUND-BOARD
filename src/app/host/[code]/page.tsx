import { HostPage } from '@/components/HostPage';

export default async function Page({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  return <HostPage code={code} />;
}
