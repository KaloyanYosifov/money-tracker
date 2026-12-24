import { useRouter, type Href } from "expo-router";

import { DeskScreen } from "../../src/ui/nav/DeskScreen";
import { TradeCheck } from "../../src/ui/screens/TradeCheck";

export default function TradeCheckRoute() {
  const router = useRouter();

  const close = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/plan" as Href);
  };

  return (
    <DeskScreen form>
      <TradeCheck onClose={close} />
    </DeskScreen>
  );
}
