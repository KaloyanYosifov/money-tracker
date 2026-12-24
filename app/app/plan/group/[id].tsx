import { useLocalSearchParams, useRouter, type Href } from "expo-router";

import { DeskScreen } from "../../../src/ui/nav/DeskScreen";
import { GroupForm } from "../../../src/ui/screens/GroupForm";

/** /plan/group/new opens an empty form. Any other ID opens an edit. */
export default function GroupRoute() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();

  const close = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/plan" as Href);
  };

  return (
    <DeskScreen form>
      <GroupForm key={id} id={id === "new" ? null : id} onClose={close} />
    </DeskScreen>
  );
}
