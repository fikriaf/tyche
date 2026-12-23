// Catches what goes wrong while drawing, so one broken part never leaves an empty page.
import { Component, type ReactNode } from "react";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";

export class Crash extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? (
      <Banner
        status="error"
        title="This part didn't load"
        description="Your money and your key are not affected. If reloading doesn't help, check that the server is running."
        endContent={<Button label="Reload" size="sm" onClick={() => location.reload()} />}
      />
    ) : this.props.children;
  }
}
