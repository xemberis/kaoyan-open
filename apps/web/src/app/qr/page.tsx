import { getDb, resolveQrPayload } from "@kaoyan-open/app-core";
import { QrClient } from "./QrClient";

export const dynamic = "force-dynamic";

export default function QrResolverPage() {
  const db = getDb();
  const initialFallback = resolveQrPayload(db, "").fallbackQuestions ?? [];
  return <QrClient initialFallbackQuestions={initialFallback as never} />;
}
