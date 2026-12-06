import Clutter from "gi://Clutter";
import Shell from "gi://Shell";
import * as Main from "resource:///org/gnome/shell/ui/main.js";
import { IconAnimator } from "./iconAnimations.js";

/**
 * Owns App Grid icon animation and application activation.
 * The gesture and context-menu controllers call this module through the
 * callbacks exposed by IconInteractionController.
 */
export class AppIconAnimationController {
    constructor(settings, helpers) {
        this._settings = settings;
        this._isActorUsable = helpers.isActorUsable;
        this._appearanceController = helpers.appearanceController;
        this._appLaunchPending = false;
        this._appLaunchGeneration = 0;
    }

    cancelPendingLaunch() {
        this._appLaunchGeneration++;
        this._appLaunchPending = false;
    }

    animate(
        item,
        kind,
        activeOverride = null,
        onComplete = null,
        durationOverride = null,
    ) {
        if (!item || !this._isActorUsable(item)) return false;

        const baseIcon = item.icon;

        if (!baseIcon || !this._isActorUsable(baseIcon)) return false;

        const icon = baseIcon.icon;

        if (!icon || !this._isActorUsable(icon)) return false;

        const overlay = item._chRunningOverlay;
        const animationActor =
            overlay && this._isActorUsable(overlay) ? overlay : icon;

        if (animationActor._chGridExitPending) return false;

        if (animationActor._chGridEntranceOpacityPending) {
            animationActor._chGridEntranceGeneration =
                (animationActor._chGridEntranceGeneration ?? 0) + 1;
            animationActor.remove_transition("opacity");
            animationActor.opacity = 255;
            animationActor._chGridEntranceOpacityPending = false;
        }

        const active =
            activeOverride !== null
                ? activeOverride
                : kind === "press"
                  ? item.pressed
                  : item.hover;

        const prefix =
            kind === "press" ? "app-grid-icon-press" : "app-grid-icon-hover";

        const curveName = this._settings.get_string(`${prefix}-curve`);
        const inDuration =
            durationOverride ??
            this.getCurveDuration(`${prefix}-in-durations`, curveName);
        const outDuration =
            durationOverride ??
            this.getCurveDuration(`${prefix}-out-durations`, curveName);

        return IconAnimator.scale(animationActor, {
            active,
            targetScale: this._settings.get_double(`${prefix}-scale`),
            curveName,
            inDuration,
            outDuration,
            onComplete:
                typeof onComplete === "function"
                    ? () => onComplete(animationActor)
                    : null,
        });
    }

    activateAppFromIcon(item, button) {
        if (!this._isActorUsable(item) || this._appLaunchPending) return;

        const app = item.app;
        if (!app) {
            Main.overview.hide();
            return;
        }

        const event = Clutter.get_current_event();
        const modifiers = event ? event.get_state() : 0;
        const isMiddleButton = button && button === Clutter.BUTTON_MIDDLE;
        const isCtrlPressed =
            (modifiers & Clutter.ModifierType.CONTROL_MASK) !== 0;
        const openNewWindow =
            app.can_open_new_window() &&
            app.state === Shell.AppState.RUNNING &&
            (isCtrlPressed || isMiddleButton);

        this._appLaunchPending = true;
        const generation = ++this._appLaunchGeneration;

        const launchAppAndCloseOverview = (animationActor = null) => {
            if (generation !== this._appLaunchGeneration) return;

            if (this._isActorUsable(animationActor)) {
                let hiddenId = 0;
                hiddenId = Main.overview.connect("hidden", () => {
                    try {
                        Main.overview.disconnect(hiddenId);
                    } catch (_error) {}

                    if (this._isActorUsable(animationActor))
                        IconAnimator.reset(animationActor);
                });
            }

            try {
                if (openNewWindow) app.open_new_window(-1);
                else app.activate();
            } catch (error) {
                logError(error, "Alt Overview: не вдалося запустити програму");
            }

            this._appLaunchPending = false;
            Main.overview.hide();
        };

        const curveName = this._settings.get_string(
            "app-grid-icon-press-curve",
        );
        const duration = this.getCurveDuration(
            "app-grid-icon-press-in-durations",
            curveName,
        );

        const animationStarted = this.animate(
            item,
            "press",
            true,
            (animationActor) => launchAppAndCloseOverview(animationActor),
            duration,
        );

        if (!animationStarted && generation === this._appLaunchGeneration)
            launchAppAndCloseOverview();
    }

    getCurveDuration(key, curveName) {
        const values = this._settings.get_value(key).deep_unpack();
        return curveName in values ? values[curveName] : 200;
    }

    animateLabelVisibility(item, visible) {
        this._appearanceController.animateLabelVisibility(
            item,
            visible,
            (key, curveName) => this.getCurveDuration(key, curveName),
        );
    }

}
