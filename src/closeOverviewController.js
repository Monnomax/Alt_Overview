import Clutter from "gi://Clutter";
import { WindowPreview } from "resource:///org/gnome/shell/ui/windowPreview.js";

import * as Main from "resource:///org/gnome/shell/ui/main.js";

export default class CloseOverviewController {
    constructor(settings) {
        this._settings = settings;
        this._handlerId = null;
        this._windowPreviewInitPatch = null;
    }

    enable() {
        this._installWindowPreviewMiddleClick();
        this._handlerId = global.stage.connect(
            "captured-event",
            (_actor, event) => {
                if (event.type() !== Clutter.EventType.BUTTON_PRESS)
                    return Clutter.EVENT_PROPAGATE;

                return this._handleButtonPress(event);
            },
        );
    }

    disable() {
        if (this._handlerId !== null) {
            global.stage.disconnect(this._handlerId);
            this._handlerId = null;
        }

        this._restoreWindowPreviewMiddleClick();
        this._settings = null;
    }

    _installWindowPreviewMiddleClick() {
        if (this._windowPreviewInitPatch)
            return;

        const prototype = WindowPreview.prototype;
        const originalInit = prototype._init;
        const controller = this;

        const patchedInit = function (...args) {
            originalInit.apply(this, args);
            controller._configureWindowPreviewMiddleClick(this);
        };

        prototype._init = patchedInit;
        this._windowPreviewInitPatch = {
            prototype,
            originalInit,
            patchedInit,
        };

        // Also configure previews that already exist when the extension is enabled.
        const stack = [global.stage];
        while (stack.length > 0) {
            const actor = stack.pop();
            if (!actor)
                continue;

            if (actor instanceof WindowPreview)
                this._configureWindowPreviewMiddleClick(actor);

            const childCount = actor.get_n_children?.() ?? 0;
            for (let index = 0; index < childCount; index++) {
                const child = actor.get_child_at_index(index);
                if (child)
                    stack.push(child);
            }
        }
    }

    _configureWindowPreviewMiddleClick(preview) {
        if (preview._altOverviewMiddleClickGesture)
            return;

        // GNOME's built-in ClickGesture calls _activate() for any mouse button
        // unless its required button is restricted. Keep its normal left-click
        // activation, but prevent it from treating the middle button as Activate.
        const clickGesture = preview.get_actions().find(
            action => action instanceof Clutter.ClickGesture,
        );

        if (!clickGesture) {
            logError(
                new Error("WindowPreview ClickGesture was not found"),
                "Alt Overview: cannot install middle-click close handler",
            );
            return;
        }

        const originalRequiredButton = clickGesture.get_required_button();
        clickGesture.set_required_button(1);

        // Handle middle-click on the actual WindowPreview actor. This bypasses
        // stage hit-testing and cannot be mistaken for an Overview background click.
        const middleClickGesture = new Clutter.ClickGesture();
        middleClickGesture.set_required_button(2);
        middleClickGesture.connect(
            "should-handle-sequence",
            () => this._settings?.get_boolean("close-on-middle-click") ?? false,
        );
        middleClickGesture.connect("recognize", () => {
            if (!this._settings?.get_boolean("close-on-middle-click"))
                return;

            if (preview._closeRequested)
                return;

            if (typeof preview._deleteAll === "function") {
                // Use GNOME's own close path, including attached dialog windows.
                preview._deleteAll();
            } else if (preview.metaWindow) {
                preview.metaWindow.delete(global.get_current_time());
            }
        });

        preview.add_action(middleClickGesture);
        preview._altOverviewMiddleClickGesture = middleClickGesture;
        preview._altOverviewOriginalClickGesture = clickGesture;
        preview._altOverviewOriginalClickButton = originalRequiredButton;
    }

    _restoreWindowPreviewMiddleClick() {
        const restorePreview = preview => {
            const middleGesture = preview._altOverviewMiddleClickGesture;
            if (middleGesture) {
                preview.remove_action(middleGesture);
                delete preview._altOverviewMiddleClickGesture;
            }

            const clickGesture = preview._altOverviewOriginalClickGesture;
            if (clickGesture) {
                clickGesture.set_required_button(
                    preview._altOverviewOriginalClickButton,
                );
                delete preview._altOverviewOriginalClickGesture;
                delete preview._altOverviewOriginalClickButton;
            }
        };

        const stack = [global.stage];
        while (stack.length > 0) {
            const actor = stack.pop();
            if (!actor)
                continue;

            if (actor instanceof WindowPreview)
                restorePreview(actor);

            const childCount = actor.get_n_children?.() ?? 0;
            for (let index = 0; index < childCount; index++) {
                const child = actor.get_child_at_index(index);
                if (child)
                    stack.push(child);
            }
        }

        const patch = this._windowPreviewInitPatch;
        if (patch) {
            // Do not overwrite a wrapper another extension may have installed later.
            if (patch.prototype._init === patch.patchedInit)
                patch.prototype._init = patch.originalInit;
            this._windowPreviewInitPatch = null;
        }
    }


    _getWindowPreview(target) {
        let current = target;
        while (current) {
            if (current instanceof WindowPreview)
                return current;
            current = current.get_parent?.() ?? null;
        }
        return null;
    }

    _isInsideWindowPicker(target) {
        let current = target;
        while (current) {
            if (current instanceof WindowPreview)
                return true;
            if (
                typeof current.get_style_class_name === "function" &&
                current.get_style_class_name() === "window-picker"
            )
                return true;
            current = current.get_parent?.() ?? null;
        }
        return false;
    }

    _handleButtonPress(event) {
        if (!Main.overview.visible) return Clutter.EVENT_PROPAGATE;

        // Ignore pointer events originating from the on-screen keyboard.
        const keyboardBox = Main.layoutManager?.keyboardBox;
        const eventActor = global.stage.get_event_actor(event);

        if (eventActor && keyboardBox?.contains(eventActor))
            return Clutter.EVENT_PROPAGATE;

        const button = event.get_button();

        /*
         * AppIcon займає всю плитку 150x150, але клікабельною
         * графічною областю є лише внутрішній St.Icon.
         *
         * Обробляємо решту плитки як тло Overview ще на capture-фазі,
         * до того, як подія потрапить до St.Button.
         */
        if (button === 2) {
            if (!this._settings.get_boolean("close-on-middle-click"))
                return Clutter.EVENT_PROPAGATE;

            const [stageX, stageY] = event.get_coords();
            const eventActor = global.stage.get_event_actor(event);
            const reactiveTarget = global.stage.get_actor_at_pos(
                Clutter.PickMode.REACTIVE,
                stageX,
                stageY,
            );
            const allTarget = global.stage.get_actor_at_pos(
                Clutter.PickMode.ALL,
                stageX,
                stageY,
            );
            const targets = [eventActor, reactiveTarget, allTarget].filter(Boolean);

            // Never handle a WindowPreview at the stage level. Its own gesture
            // will close the window, while the normal activation gesture is left-click only.
            if (targets.some(actor => this._getWindowPreview(actor)))
                return Clutter.EVENT_PROPAGATE;

            // Avoid treating an unresolved actor inside WindowPicker as empty Overview background.
            if (targets.some(actor => this._isInsideWindowPicker(actor)))
                return Clutter.EVENT_PROPAGATE;

            // Preserve middle-click-to-close on genuine Overview/AppGrid background areas.
            if (this._isAppIconTileBackground(stageX, stageY)) {
                Main.overview.hide();
                return Clutter.EVENT_STOP;
            }

            const backgroundTarget = reactiveTarget ?? allTarget ?? eventActor;
            if (backgroundTarget && this._isBackgroundTarget(backgroundTarget)) {
                Main.overview.hide();
                return Clutter.EVENT_STOP;
            }

            return Clutter.EVENT_PROPAGATE;
        }

        if (button === 1 || button === 3) {
            const [x, y] = event.get_coords();

            if (this._isAppIconTileBackground(x, y)) {
                const setting =
                    button === 1 ? "close-on-left-click" : "close-on-right-click";

                if (this._settings.get_boolean(setting))
                    Main.overview.hide();

                // Never propagate clicks from an empty AppIcon tile.
                return Clutter.EVENT_STOP;
            }
        }

        // Only left and right clicks can close Overview.
        if (button !== 1 && button !== 3) return Clutter.EVENT_PROPAGATE;

        const setting =
            button === 1 ? "close-on-left-click" : "close-on-right-click";

        if (!this._settings.get_boolean(setting))
            return Clutter.EVENT_PROPAGATE;

        const [x, y] = event.get_coords();
        const target = global.stage.get_actor_at_pos(
            Clutter.PickMode.REACTIVE,
            x,
            y,
        );

        if (!target || this._isBackgroundTarget(target)) {
            Main.overview.hide();
            return Clutter.EVENT_STOP;
        }

        return Clutter.EVENT_PROPAGATE;
    }

    _isAppIconTileBackground(stageX, stageY) {
        const appDisplay =
            Main.overview?._overview?._controls?._appDisplay;
        const grid = appDisplay?._grid;

        if (!appDisplay?.visible || !grid) return false;

        for (let index = 0; index < grid.get_n_children(); index++) {
            const item = grid.get_child_at_index(index);

            if (!item?.app || !item.visible || !item.icon?.icon)
                continue;

            const icon = item.icon.icon;

            try {
                /*
                 * Спочатку перевіряємо координати відносно плитки.
                 * Це працює незалежно від item.reactive.
                 */
                const [tileValid, tileX, tileY] =
                    item.transform_stage_point(stageX, stageY);

                if (
                    !tileValid ||
                    tileX < 0 ||
                    tileY < 0 ||
                    tileX >= item.width ||
                    tileY >= item.height
                )
                    continue;

                /*
                 * Якщо координати потрапляють у St.Icon,
                 * це клік по графічній іконці, а не по тлу.
                 */
                if (icon.visible) {
                    const [iconValid, iconX, iconY] =
                        icon.transform_stage_point(stageX, stageY);

                    if (
                        iconValid &&
                        iconX >= 0 &&
                        iconY >= 0 &&
                        iconX < icon.width &&
                        iconY < icon.height
                    )
                        return false;
                }

                return true;
            } catch (_error) {
                // Актор міг бути перебудований під час оновлення AppGrid.
            }
        }

        return false;
    }

    _isBackgroundTarget(target) {
        const appDisplay =
            Main.overview?._overview?._controls?._appDisplay;

        // Empty Overview background.
        if (
            typeof target.get_name === "function" &&
            target.get_name() === "overviewGroup"
        ) {
            return true;
        }

        // In AppGrid the reactive AppDisplay fills the monitor area around
        // its scroll view, so clicks in those margins target AppDisplay itself.
        if (appDisplay?.visible && target === appDisplay) return true;

        // This must be the actual reactive target, not just an ancestor,
        // so clicks on AppGrid icons and folders continue to work normally.
        if (
            typeof target.get_style_class_name === "function" &&
            [
                "apps-scroll-view",
                "controls-manager",
                "workspaces-view",
            ].includes(target.get_style_class_name())
        ) {
            return true;
        }

        // WindowPicker may return an actor inside a workspace. Stop at a
        // WindowPreview so clicking a real window does not close Overview.
        let current = target;

        while (current) {
            if (current.constructor?.name === "WindowPreview") return false;

            if (
                typeof current.get_style_class_name === "function" &&
                current.get_style_class_name() === "window-picker"
            ) {
                return true;
            }

            current = current.get_parent?.() ?? null;
        }

        return false;
    }
}
