import { ControllerPage } from '@/components/ControllerPage';

export default async function Page({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  return <ControllerPage code={code} />;
}
