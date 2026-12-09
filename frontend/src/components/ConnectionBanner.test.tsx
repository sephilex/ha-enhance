import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import App from "../App";
import { DemoConfigLoader, createDemoHaClient } from "../demo/demoConfigLoader";

describe("ConnectionBanner", () => {
  it("hides when connected, shows non-blocking status across disconnect/error/connecting states, and reconciles offline updates on reconnect", async () => {
    const user = userEvent.setup();
    const configLoader = new DemoConfigLoader("/");
    const haClient = createDemoHaClient(configLoader);

    render(<App haClient={haClient} configLoader={configLoader} />);

    expect(
      await screen.findByRole("heading", { level: 1, name: "HA Enhance Demo" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("status", { name: "Connection status" })).not.toBeInTheDocument();

    // Simulate network drop -> reconnecting state
    act(() => {
      haClient.emitConnectionStatus("reconnecting");
    });

    const banner = await screen.findByRole("status", { name: "Connection status" });
    expect(banner).toHaveAttribute("aria-live", "polite");
    expect(banner).toHaveAttribute("data-connection-status", "reconnecting");
    expect(banner).toHaveTextContent("Connection lost — reconnecting to Home Assistant…");

    // Underlying floorplan and navigation controls remain interactive while the banner is displayed
    const main = screen.getByRole("main");
    const kitchenPin = within(main).getByRole("button", { name: /Kitchen Island/i });
    await user.click(kitchenPin);
    expect(haClient.getServiceCalls()).toContainEqual({
      domain: "light",
      service: "toggle",
      target: { entity_id: "light.demo_kitchen_island" },
    });

    const floorNav = screen.getByRole("navigation", { name: "Floors" });
    const upperButton = within(floorNav).getByRole("button", { name: "Upper Floor" });
    await user.click(upperButton);
    expect(upperButton).toHaveAttribute("aria-current", "page");

    const groundButton = within(floorNav).getByRole("button", { name: "Ground Floor" });
    await user.click(groundButton);

    // Verify error and connecting status messages
    act(() => {
      haClient.emitConnectionStatus("error");
    });
    expect(screen.getByRole("status", { name: "Connection status" })).toHaveTextContent(
      "Home Assistant connection error — retrying automatically…",
    );

    act(() => {
      haClient.emitConnectionStatus("connecting");
    });
    expect(screen.getByRole("status", { name: "Connection status" })).toHaveTextContent(
      "Connecting to Home Assistant…",
    );

    // Mutate remote state while offline (Living Ceiling turns off remotely)
    act(() => {
      haClient.simulateDisconnect();
      haClient.setOfflineEntityState("light.demo_living_ceiling", {
        entity_id: "light.demo_living_ceiling",
        state: "off",
        attributes: { friendly_name: "Living Ceiling", brightness: 0 },
      });
    });

    const livingCeilingPin = within(main).getByRole("button", { name: /Living Ceiling/i });
    expect(livingCeilingPin).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("status", { name: "Connection status" })).toHaveTextContent(
      "Connection lost — reconnecting to Home Assistant…",
    );

    // Reconnect reconciles offline state and clears the banner automatically without reload
    act(() => {
      haClient.simulateReconnect();
    });

    expect(screen.queryByRole("status", { name: "Connection status" })).not.toBeInTheDocument();
    expect(within(main).getByRole("button", { name: /Living Ceiling/i })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });
});
