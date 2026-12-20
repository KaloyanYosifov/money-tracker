import { AuthScreen } from "../../src/ui/auth/AuthUI";
import { LoginButton } from "../../src/ui/auth/LoginForms";

export default function LoginScreen() {
  return (
    <AuthScreen title="Log in" text="Your data stays on this device and syncs to your own server.">
      <LoginButton label="Log in" />
    </AuthScreen>
  );
}
