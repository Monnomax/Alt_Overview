import GObject from "gi://GObject";
import { InjectionManager } from "resource:///org/gnome/shell/extensions/extension.js";
import { FolderView } from "resource:///org/gnome/shell/ui/appDisplay.js";
import { AppGridContextMenuController } from "./appGridContextMenuController.js";
import { AppIconGestureController } from "./appIconGestureController.js";
import { AppIconAnimationController } from "./appIconAnimationController.js";
import * as Main from "resource:///org/gnome/shell/ui/main.js";
import { RunningIndicators } from "./runningIndicators.js";
import { FolderDragDiagnostics } from "./folderDragDiagnostics.js";
import { HiddenAppsController } from "./hiddenAppsController.js";
import {
    APP_ICON_SIZES,
    APP_ICON_TILE_SIZE,
    HOVER_Z_POSITION,
    ICON_TEXTURE_OVERSAMPLE,
    LABEL_OFFSET_Y,
    TILE_REFERENCE_SCALE,
    IconAppearanceController,
} from "./iconAppearanceController.js";
import { IconGridEntranceController } from "./iconGridEntranceController.js";
import { IconGridGeometryDiagnostics } from "./iconGridGeometryDiagnostics.js";

export class IconInteractionController {
    static ICON_TEXTURE_OVERSAMPLE = ICON_TEXTURE_OVERSAMPLE;
    static ICON_SIZE = APP_ICON_SIZES;
    static LABEL_OFFSET_Y = LABEL_OFFSET_Y;
    static APP_ICON_TILE_SIZE = APP_ICON_TILE_SIZE;
    static HOVER_Z_POSITION = HOVER_Z_POSITION;
    static TILE_REFERENCE_SCALE = TILE_REFERENCE_SCALE;

    constructor(settings, appDisplay) {
        this._settings = settings;
        this._appDisplay = appDisplay;
        this._hiddenAppsController = new HiddenAppsController(
            settings,
            appDisplay,
        );
        this._runningIndicators = new RunningIndicators(settings);
        this._geometryDiagnostics = new IconGridGeometryDiagnostics();
        this._appearanceController = new IconAppearanceController(
            settings,
            appDisplay,
            this._runningIndicators,
            (actor) => this._isActorUsable(actor),
            this._geometryDiagnostics,
        );
        this._animationController = new AppIconAnimationController(settings, {
            isActorUsable: (actor) => this._isActorUsable(actor),
            appearanceController: this._appearanceController,
        });

        this._contextMenuController = new AppGridContextMenuController(
            settings,
            appDisplay,
            this._hiddenAppsController,
            {
                isActorUsable: (actor) => this._isActorUsable(actor),
                disconnectSignalSafely: (actor, id) =>
                    this._disconnectSignalSafely(actor, id),
                removeActionSafely: (actor, action) =>
                    this._removeActionSafely(actor, action),
                animate: (item, kind, active) =>
                    this._animate(item, kind, active),
                animateLabelVisibility: (item, visible) =>
                    this._animateLabelVisibility(item, visible),
                hoverZPosition: HOVER_Z_POSITION,
            },
        );

        this._gestureController = new AppIconGestureController(settings, {
            isActorUsable: (actor) => this._isActorUsable(actor),
            disconnectSignalSafely: (actor, id) =>
                this._disconnectSignalSafely(actor, id),
            removeActionSafely: (actor, action) =>
                this._removeActionSafely(actor, action),
            ensureRunningOverlay: (item) =>
                this._runningIndicators.ensureOverlay(item),
            ensureLabelOverlay: (item) => this._ensureLabelOverlay(item),
            ensureOpenDesktopFileMenuHook: (item) =>
                this._contextMenuController.ensureOpenDesktopFileMenuHook(item),
            removeFolderLongPressGesture: (item) =>
                this._contextMenuController.removeFolderLongPressGesture(item),
            restoreFolderLongPressGesture: (item) =>
                this._contextMenuController.restoreFolderLongPressGesture(item),
            animateLabelVisibility: (item, visible) =>
                this._animateLabelVisibility(item, visible),
            animate: (item, kind, active) => this._animate(item, kind, active),
            installFixedPreferredSize: (item) =>
                this._installFixedPreferredSize(item),
            closeAppWindows: (item) => this._closeAppWindows(item),
            activateAppFromIcon: (item, button) =>
                this._activateAppFromIcon(item, button),
            hoverZPosition: HOVER_Z_POSITION,
        });

        this._folderDragDiagnosticsController = new FolderDragDiagnostics(
            appDisplay,
        );

        this._folderViewInjectionManager = new InjectionManager();

        this._folderViewInjectionManager.overrideMethod(
            FolderView.prototype,
            "vfunc_unmap",
            (originalMethod) => {
                return function (...args) {
                    this._resetDragPageSwitch?.();
                    return originalMethod.apply(this, args);
                };
            },
        );

        this._controls = Main.overview?._overview?._controls ?? null;
        this._gridEntranceController = new IconGridEntranceController(
            settings,
            appDisplay,
            this._controls,
            (actor) => this._isActorUsable(actor),
            (key, curveName) => this._getCurveDuration(key, curveName),
        );
        this._viewLoadedId = appDisplay.connect("view-loaded", () => {
            this.updateNamesVisibility();
            this._gridEntranceController.schedulePending();
        });

    }

    _isActorUsable(actor) {
        if (
            !actor ||
            (typeof actor !== "object" && typeof actor !== "function")
        )
            return false;

        try {
            if (actor._destroyed) return false;

            return !actor.is_destroyed?.();
        } catch (_error) {
            return false;
        }
    }

    _disconnectSignalSafely(actor, handlerId) {
        if (!handlerId || !this._isActorUsable(actor)) return;

        try {
            if (GObject.signal_handler_is_connected(actor, handlerId))
                actor.disconnect(handlerId);
        } catch (_error) {}
    }

    _removeActionSafely(actor, action) {
        if (!action || !this._isActorUsable(actor)) return;

        try {
            const actions = actor.get_actions?.();

            if (!actions || actions.includes(action))
                actor.remove_action(action);
        } catch (_error) {}
    }

    updateNamesVisibility() {
        this._appearanceController.updateNamesVisibility(
            (item, isFolderViewItem) =>
                this._gestureController.ensureHoverHandler(item, isFolderViewItem),
        );
    }

    applyNameVisibilityMode(item, mode, isFolderViewItem = false) {
        this._appearanceController.applyNameVisibilityMode(
            item,
            mode,
            isFolderViewItem,
            (targetItem, isFolderItem) =>
                this._gestureController.ensureHoverHandler(targetItem, isFolderItem),
        );
    }

    lockTileSize(item, _baseSize = null) {
        return this._appearanceController.lockTileSize(item);
    }

    applyIconSize(item, _baseSize = null) {
        this._appearanceController.applyIconSize(item);
    }

    disable() {
        this._animationController?.cancelPendingLaunch();

        this._hiddenAppsController?.destroy();
        this._hiddenAppsController = null;
        this._folderDragDiagnosticsController?.destroy();
        this._folderDragDiagnosticsController = null;

        const grid = this._appDisplay?._grid;
        const folderViews = (this._appDisplay?._folderIcons ?? [])
            .map((folderIcon) => folderIcon?.view)
            .filter((folderView) => this._isActorUsable(folderView));
        const items = new Set();
        const folderItems = new Set();

        if (grid) {
            for (let index = 0; index < grid.get_n_children(); index++) {
                const item = grid.get_child_at_index(index);
                if (item) items.add(item);
            }
        }

        for (const folderView of folderViews) {
            try {
                for (const item of folderView.getAllItems?.() ?? []) {
                    if (!item) continue;
                    items.add(item);
                    folderItems.add(item);
                }
            } catch (_error) {}
        }

        for (const folderView of folderViews) {
            if (!this._isActorUsable(folderView)) continue;

            try {
                folderView._resetDragPageSwitch?.();
            } catch (_error) {}
        }

        this._folderViewInjectionManager?.clear();
        this._contextMenuController?.destroy();

        if (this._viewLoadedId) {
            this._appDisplay.disconnect(this._viewLoadedId);
            this._viewLoadedId = 0;
        }

        this._gridEntranceController?.destroy();
        this._gridEntranceController = null;

        for (const item of items) {
            if (!this._isActorUsable(item)) continue;

            if (folderItems.has(item)) {
                this._appearanceController?.cleanupFolderItem(item);
                this._gestureController?.cleanupFolderItem(item);
                continue;
            }

            this._contextMenuController?.cleanupItem(item);

            const baseIcon = item.icon;
            const iconRef = baseIcon?.icon;
            const icon =
                iconRef && this._isActorUsable(iconRef) ? iconRef : null;
            this._appearanceController?.cleanupItem(item);
            this._gestureController?.cleanupItem(item, icon);
        }

        this._animationController = null;
        this._gestureController = null;
        this._contextMenuController = null;

        this._geometryDiagnostics.schedule(this._appDisplay, "disabled");
    }

    _animate(...args) {
        return this._animationController.animate(...args);
    }

    _activateAppFromIcon(item, button) {
        return this._animationController.activateAppFromIcon(item, button);
    }

    _getCurveDuration(key, curveName) {
        return this._animationController.getCurveDuration(key, curveName);
    }

    _animateLabelVisibility(item, visible) {
        return this._animationController.animateLabelVisibility(item, visible);
    }

    _ensureLabelOverlay(item) {
        this._appearanceController.ensureLabelOverlay(item);
    }

    _installFixedPreferredSize(item) {
        this._appearanceController.installFixedPreferredSize(item);
    }

    _closeAppWindows(item) {
        const app = item?.app;

        if (!app) return;

        const windows = app.get_windows?.() ?? [];

        if (!windows.length) return;

        const timestamp = global.get_current_time();

        for (const window of windows) {
            if (!window) continue;

            if (typeof window.can_close === "function" && !window.can_close())
                continue;

            window.delete(timestamp);
        }
    }


}
