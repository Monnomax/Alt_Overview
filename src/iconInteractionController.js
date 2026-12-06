import {
    disconnectSignalSafely,
    isActorUsable,
    removeActionSafely,
} from "./actorUtils.js";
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
    HOVER_Z_POSITION,
    IconAppearanceController,
} from "./iconAppearanceController.js";
import { IconGridEntranceController } from "./iconGridEntranceController.js";
import { IconGridGeometryDiagnostics } from "./iconGridGeometryDiagnostics.js";

export class IconInteractionController {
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
            isActorUsable,
            this._geometryDiagnostics,
        );
        this._animationController = new AppIconAnimationController(settings, {
            isActorUsable: isActorUsable,
            appearanceController: this._appearanceController,
        });

        this._contextMenuController = new AppGridContextMenuController(
            settings,
            appDisplay,
            this._hiddenAppsController,
            {
                isActorUsable,
                disconnectSignalSafely,
                removeActionSafely,
                animationController: this._animationController,
                hoverZPosition: HOVER_Z_POSITION,
            },
        );

        this._gestureController = new AppIconGestureController(settings, {
            isActorUsable,
            disconnectSignalSafely,
            removeActionSafely,
            runningIndicators: this._runningIndicators,
            contextMenuController: this._contextMenuController,
            appearanceController: this._appearanceController,
            animationController: this._animationController,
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
            isActorUsable,
            this._animationController.getCurveDuration.bind(
                this._animationController,
            ),
        );
        this._viewLoadedId = appDisplay.connect("view-loaded", () => {
            this.updateNamesVisibility();
            this._gridEntranceController.schedulePending();
        });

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
            .filter((folderView) => isActorUsable(folderView));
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
            if (!isActorUsable(folderView)) continue;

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
            if (!isActorUsable(item)) continue;

            if (folderItems.has(item)) {
                this._appearanceController?.cleanupFolderItem(item);
                this._gestureController?.cleanupFolderItem(item);
                continue;
            }

            this._contextMenuController?.cleanupItem(item);

            const baseIcon = item.icon;
            const iconRef = baseIcon?.icon;
            const icon =
                iconRef && isActorUsable(iconRef) ? iconRef : null;
            this._appearanceController?.cleanupItem(item);
            this._gestureController?.cleanupItem(item, icon);
        }

        this._animationController = null;
        this._gestureController = null;
        this._contextMenuController = null;

        this._geometryDiagnostics.schedule(this._appDisplay, "disabled");
    }

}
