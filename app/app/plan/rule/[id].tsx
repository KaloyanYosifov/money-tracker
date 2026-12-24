import { useLocalSearchParams, useRouter, type Href } from "expo-router";

import { DeskScreen } from "../../../src/ui/nav/DeskScreen";
import { RuleForm } from "../../../src/ui/screens/RuleForm";

/** /plan/rule/new opens an empty form. Any other ID opens an edit. */
export default function RuleRoute() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();

  const close = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/plan" as Href);
  };

  return (
    <DeskScreen form>
      <RuleForm key={id} id={id === "new" ? null : id} onClose={close} />
    </DeskScreen>
  );
}
