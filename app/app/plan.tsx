import { useRouter, type Href } from "expo-router";

import { DeskScreen } from "../src/ui/nav/DeskScreen";
import { PlanScreen } from "../src/ui/screens/Plan";

export default function PlanRoute() {
  const router = useRouter();

  const close = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/portfolio" as Href);
  };

  return (
    <DeskScreen>
      <PlanScreen
        onBack={close}
        onAddGroup={() => router.push("/plan/group/new" as Href)}
        onOpenGroup={(id) => router.push(`/plan/group/${id}` as Href)}
        onAddRule={() => router.push("/plan/rule/new" as Href)}
        onOpenRule={(id) => router.push(`/plan/rule/${id}` as Href)}
        onCheckTrade={() => router.push("/plan/check" as Href)}
      />
    </DeskScreen>
  );
}
