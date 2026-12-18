import Clutter from "gi://Clutter";

/**
 * Owns pointer, click and drag interactions for App Grid icons.
 * Icon styling, animation, activation and menu operations are delegated to
 * their owning controllers through direct references supplied by the coordinator.
 */
export class AppIconGestureController {
    constructor(settings, helpers) {
        this._settings = settings;
        this._isActorUsable = helpers.isActorUsable;
        this._disconnectSignalSafely = helpers.disconnectSignalSafely;
        this._removeActionSafely = helpers.removeActionSafely;
        this._runningIndicators = helpers.runningIndicators;
        this._contextMenuController = helpers.contextMenuController;
        this._appearanceController = helpers.appearanceController;
        this._animationController = helpers.animationController;
        this._hoverZPosition = helpers.hoverZPosition;
    }

    ensureHoverHandler(item, isFolderViewItem = false) {
        if (!item || !this._isActorUsable(item)) return;

        const baseIcon = item.icon;

        if (!baseIcon || !this._isActorUsable(baseIcon)) return;

        const label = baseIcon.label;
        if (label && !this._isActorUsable(label)) return;

        const icon = baseIcon.icon;

        if (!icon || !this._isActorUsable(icon)) return;

        for (const actor of [
            item._iconContainer,
            baseIcon._box,
            baseIcon._iconBin,
        ]) {
            if (actor && !this._isActorUsable(actor)) return;
        }

        if (isFolderViewItem) {
            item._chFolderViewInteractionHandled = true;
            this._contextMenuController.removeFolderLongPressGesture(item);
            return;
        }

        this._runningIndicators.ensureOverlay(item);

        const isFolder = item.has_style_class_name?.("app-folder") === true;

        if (!isFolder) {
            this._appearanceController.ensureLabelOverlay(item);
            this._contextMenuController.ensureOpenDesktopFileMenuHook(item);
        }

        if (
            !isFolder &&
            item.icon?.label &&
            item._iconContainer &&
            item.icon._box &&
            item.icon.label.get_parent() === item.icon._box
        ) {
            const label = item.icon.label;

            item.icon._box.remove_child(label);
            item._iconContainer.add_child(label);

            label.x_expand = true;
            label.x_align = Clutter.ActorAlign.CENTER;
            label.y_align = Clutter.ActorAlign.END;

            label.queue_relayout();
            item._iconContainer.queue_relayout();
        }

        if (item._chHoverInteractionInstalled && item._chHoverIcon === icon) {
            item.reactive = isFolder;
            item.track_hover = false;
            icon.reactive = true;

            return;
        }

        const oldIcon = item._chHoverIcon;

        if (oldIcon && oldIcon !== icon) {
            item._chIconEnterId = 0;
            item._chIconLeaveId = 0;
            item._chIconHovered = false;

            if (item._chLeftClickGestureActor === oldIcon) {
                item._chLeftClickGesture = null;
                item._chLeftClickGestureActor = null;
            }

            if (item._chRightClickGestureActor === oldIcon) {
                item._chRightClickGesture = null;
                item._chRightClickGestureActor = null;
            }

            if (item._chMiddleClickGestureActor === oldIcon) {
                item._chMiddleClickGesture = null;
                item._chMiddleClickGestureActor = null;
            }

            if (item._chDndGestureActor === oldIcon)
                item._chDndGestureActor = null;
        }

        item._chHoverInteractionInstalled = true;
        item._chHoverIcon = icon;

        item.reactive = isFolder;
        item.track_hover = false;

        icon.reactive = true;

        if (!isFolder && typeof item.activate === "function") {
            if (!item._chActivationOverrideInstalled) {
                const activationController = this;
                item._chOriginalActivate = item.activate;
                item._chActivateHadOwnProperty =
                    Object.prototype.hasOwnProperty.call(item, "activate");

                item.activate = function (button) {
                    activationController._animationController.activateAppFromIcon(this, button);
                };

                item._chActivationOverrideInstalled = true;
            }

            const leftClickGesture = new Clutter.ClickGesture({
                required_button: Clutter.BUTTON_PRIMARY,
            });

            leftClickGesture.connect("recognize", () => {
                if (this._isActorUsable(item))
                    item.activate(Clutter.BUTTON_PRIMARY);
            });

            icon.add_action(leftClickGesture);

            item._chLeftClickGesture = leftClickGesture;
            item._chLeftClickGestureActor = icon;
        }

        if (!isFolder && typeof item.popupMenu === "function") {
            const rightClickGesture = new Clutter.ClickGesture({
                required_button: Clutter.BUTTON_SECONDARY,
                recognize_on_press: true,
            });

            rightClickGesture.connect("recognize", () => {
                if (this._isActorUsable(item)) item.popupMenu();
            });

            icon.add_action(rightClickGesture);

            item._chRightClickGesture = rightClickGesture;
            item._chRightClickGestureActor = icon;
        }

        if (!isFolder) {
            const middleClickGesture = new Clutter.ClickGesture({
                required_button: Clutter.BUTTON_MIDDLE,
                recognize_on_press: true,
            });

            middleClickGesture.connect("recognize", () => {
                if (this._isActorUsable(item))
                    this._animateMiddleClick(item);
            });

            icon.add_action(middleClickGesture);

            item._chMiddleClickGesture = middleClickGesture;
            item._chMiddleClickGestureActor = icon;
        }

        const dragGesture = item?._draggable?.startGesture;

        if (dragGesture && !isFolder) {
            item.remove_action(dragGesture);
            icon.add_action(dragGesture);

            item._chDndGesture = dragGesture;
            item._chDndGestureActor = icon;
        }

        if (item._draggable && !item._chDndReactiveLockId) {
            const draggable = item._draggable;

            item._chDndReactiveLockId = draggable.connect("drag-end", () => {
                if (item._draggable !== draggable || !this._isActorUsable(item))
                    return;

                try {
                    item.reactive = isFolder;
                    item.track_hover = false;
                } catch (_error) {}
            });
        }

        this._appearanceController.installFixedPreferredSize(item);

        if (
            !item._chOriginalUpdateMultiline &&
            typeof item._updateMultiline === "function"
        ) {
            item._chOriginalUpdateMultiline = item._updateMultiline;
        }

        const controller = this;

        item._updateMultiline = function () {
            if (!controller._isActorUsable(this)) return;

            const baseIcon = this.icon;

            if (!baseIcon || !controller._isActorUsable(baseIcon)) return;

            const label = baseIcon.label;

            if (
                !label ||
                !controller._isActorUsable(label) ||
                !this._expandTitleOnHover
            )
                return;

            const expand =
                this._forcedHighlight ||
                this._chIconHovered ||
                this.has_key_focus();

            if (this._expand === expand) return;

            this._expand = expand;

            this.clip_to_allocation = false;
            baseIcon.clip_to_allocation = false;

            if (
                this._iconContainer &&
                controller._isActorUsable(this._iconContainer)
            )
                this._iconContainer.clip_to_allocation = false;
        };

        item._chIconEnterId = icon.connect("enter-event", () => {
            if (!this._isActorUsable(item) || !this._isActorUsable(icon))
                return Clutter.EVENT_STOP;

            const baseIcon = item.icon;

            if (!baseIcon || !this._isActorUsable(baseIcon))
                return Clutter.EVENT_STOP;

            const label = baseIcon.label;

            item._chIconHovered = true;

            const mode = this._settings.get_string("app-grid-names-visibility");

            if (mode === "hover" && label && this._isActorUsable(label))
                this._animationController.animateLabelVisibility(item, true);

            item.clip_to_allocation = false;
            baseIcon.clip_to_allocation = false;

            if (item._iconContainer && this._isActorUsable(item._iconContainer))
                item._iconContainer.clip_to_allocation = false;

            item.z_position = this._hoverZPosition;
            item._updateMultiline();

            if (!item._chMiddleClickAnimationPending)
                this._animationController.animate(item, "hover", true);

            return Clutter.EVENT_PROPAGATE;
        });

        item._chIconLeaveId = icon.connect("leave-event", () => {
            if (!this._isActorUsable(item) || !this._isActorUsable(icon))
                return Clutter.EVENT_STOP;

            const baseIcon = item.icon;

            if (!baseIcon || !this._isActorUsable(baseIcon))
                return Clutter.EVENT_STOP;

            const label = baseIcon.label;

            if (item._chContextMenuOpen) return Clutter.EVENT_PROPAGATE;

            item._chIconHovered = false;

            const mode = this._settings.get_string("app-grid-names-visibility");

            if (mode === "hover" && label && this._isActorUsable(label))
                this._animationController.animateLabelVisibility(item, false);

            item.z_position = 0;
            item._updateMultiline();

            if (!item._chMiddleClickAnimationPending)
                this._animationController.animate(item, "hover", false);

            return Clutter.EVENT_PROPAGATE;
        });

        item._chPressHandlerId = item.connect("notify::pressed", () => {
            if (
                this._isActorUsable(item) &&
                item._chIconHovered &&
                !item._chMiddleClickAnimationPending
            )
                this._animationController.animate(item, "press");
        });
    }
    _animateMiddleClick(item) {
        if (item._chMiddleClickAnimationPending) return;

        const animationController = this._animationController;
        if (!animationController) {
            this._closeAppWindows(item);
            return;
        }

        item._chMiddleClickAnimationPending = true;

        const finish = () => {
            item._chMiddleClickAnimationPending = false;

            if (this._isActorUsable(item) && item._chIconHovered)
                animationController.animate(item, "hover", true);
        };

        const animationStarted = animationController.animate(
            item,
            "press",
            true,
            () => {
                if (!item._chMiddleClickAnimationPending) return;

                try {
                    this._closeAppWindows(item);
                } finally {
                    const releaseAnimationStarted =
                        animationController.animate(
                            item,
                            "press",
                            false,
                            finish,
                        );

                    if (!releaseAnimationStarted) finish();
                }
            },
        );

        if (!animationStarted && item._chMiddleClickAnimationPending) {
            try {
                this._closeAppWindows(item);
            } finally {
                finish();
            }
        }
    }

    _closeAppWindows(item) {
        const app = item?.app;
        if (!app) return;

        const windows = app.get_windows?.() ?? [];
        if (windows.length === 0) return;

        const timestamp = global.get_current_time();
        for (const window of windows) {
            if (!window) continue;
            if (typeof window.can_close === "function" && !window.can_close())
                continue;
            window.delete(timestamp);
        }
    }

    cleanupFolderItem(item) {
        if (!item) return;

        this._contextMenuController.restoreFolderLongPressGesture(item);
        item._chFolderViewInteractionHandled = false;
    }

    cleanupItem(item, icon) {
        if (!item) return;

        if (item._chActivationOverrideInstalled) {
            if (item._chActivateHadOwnProperty)
                item.activate = item._chOriginalActivate;
            else delete item.activate;

            delete item._chOriginalActivate;
            delete item._chActivateHadOwnProperty;
            delete item._chActivationOverrideInstalled;
        }

        if (item._chRightClickGesture && item._chRightClickGestureActor) {
            this._removeActionSafely(
                item._chRightClickGestureActor,
                item._chRightClickGesture,
            );
        }

        if (item._chMiddleClickGesture && item._chMiddleClickGestureActor) {
            this._removeActionSafely(
                item._chMiddleClickGestureActor,
                item._chMiddleClickGesture,
            );
        }

        item._chMiddleClickGesture = null;
        item._chMiddleClickGestureActor = null;
        item._chMiddleClickAnimationPending = false;

        item._chRightClickGesture = null;
        item._chRightClickGestureActor = null;

        if (item._chLeftClickGesture && item._chLeftClickGestureActor) {
            this._removeActionSafely(
                item._chLeftClickGestureActor,
                item._chLeftClickGesture,
            );
        }

        item._chLeftClickGesture = null;
        item._chLeftClickGestureActor = null;

        if (item._chDndGesture) {
            const gesture = item._chDndGesture;
            const gestureActor = item._chDndGestureActor;

            this._removeActionSafely(gestureActor, gesture);

            try {
                item.add_action(gesture);
            } catch (_error) {}

            item._chDndGesture = null;
            item._chDndGestureActor = null;
        }

        if (item._chDndReactiveLockId) {
            try {
                item._draggable?.disconnect(item._chDndReactiveLockId);
            } catch (_error) {}

            item._chDndReactiveLockId = 0;
        }

        item.reactive = true;
        item.track_hover = true;

        if (icon) icon.reactive = false;

        const hoverIcon = item._chHoverIcon ?? icon;

        if (hoverIcon) {
            this._disconnectSignalSafely(hoverIcon, item._chIconEnterId);

            this._disconnectSignalSafely(hoverIcon, item._chIconLeaveId);

            item._chIconEnterId = 0;
            item._chIconLeaveId = 0;
        }

        item._chHoverIcon = null;
        item._chHoverInteractionInstalled = false;
        item._chIconHovered = false;

        if (item._chHoverHandlerId) {
            this._disconnectSignalSafely(item, item._chHoverHandlerId);

            item._chHoverHandlerId = 0;
        }

        if (item._chPressHandlerId) {
            this._disconnectSignalSafely(item, item._chPressHandlerId);

            item._chPressHandlerId = 0;
        }

        if (item._chOriginalUpdateMultiline) {
            item._updateMultiline = item._chOriginalUpdateMultiline;

            item._chOriginalUpdateMultiline = null;
        }
    }
}
