import Clutter from "gi://Clutter";
import Gio from "gi://Gio";
import * as PopupMenu from "resource:///org/gnome/shell/ui/popupMenu.js";
import * as Main from "resource:///org/gnome/shell/ui/main.js";

function openDesktopFileForIcon(item) {
    const appInfo = item?.app?.get_app_info?.();
    const filename = appInfo?.get_filename?.();
    if (!filename) return;

    try {
        const uri = Gio.File.new_for_path(filename).get_uri();
        Gio.AppInfo.launch_default_for_uri(uri, null);
    } catch (error) {
        logError(error, `Could not open desktop file: ${filename}`);
    }
}

/**
 * Owns App Grid context-menu additions and their lifecycle.
 * Animation and actor-management operations are injected by the parent
 * controller so this module does not depend on IconInteractionController.
 */
export class AppGridContextMenuController {
    constructor(settings, appDisplay, hiddenAppsController, helpers) {
        this._settings = settings;
        this._appDisplay = appDisplay;
        this._hiddenAppsController = hiddenAppsController;
        this._isActorUsable = helpers.isActorUsable;
        this._disconnectSignalSafely = helpers.disconnectSignalSafely;
        this._removeActionSafely = helpers.removeActionSafely;
        this._animate = helpers.animate;
        this._animateLabelVisibility = helpers.animateLabelVisibility;
        this._hoverZPosition = helpers.hoverZPosition;

        this._openDesktopFileMenuChangedId = settings.connect(
            "changed::app-grid-show-open-desktop-file",
            () => this._updateContextMenuItems(),
        );
        this._hideAppMenuChangedId = settings.connect(
            "changed::app-grid-show-hide-app",
            () => this._updateContextMenuItems(),
        );
        this._discreteGpuMenuChangedId = settings.connect(
            "changed::app-grid-show-discrete-gpu",
            () => this._updateContextMenuItems(),
        );
    }

    destroy() {
        for (const id of [
            this._openDesktopFileMenuChangedId,
            this._hideAppMenuChangedId,
            this._discreteGpuMenuChangedId,
        ]) {
            if (!id) continue;

            try {
                this._settings.disconnect(id);
            } catch (_error) {}
        }

        this._openDesktopFileMenuChangedId = 0;
        this._hideAppMenuChangedId = 0;
        this._discreteGpuMenuChangedId = 0;
    }

    ensureOpenDesktopFileMenuHook(item) {
        this._ensureOpenDesktopFileMenuHook(item);
    }

    removeFolderLongPressGesture(item) {
        this._removeFolderLongPressGesture(item);
    }

    restoreFolderLongPressGesture(item) {
        if (!this._isActorUsable(item) || !item._chFolderLongPressGesture)
            return;

        try {
            const actions = item.get_actions?.() ?? [];
            if (!actions.includes(item._chFolderLongPressGesture))
                item.add_action(item._chFolderLongPressGesture);
        } catch (_error) {}

        item._chFolderLongPressGesture = null;
    }

    cleanupItem(item) {
        if (!item) return;

        if (item._chContextMenuOpenStateId) {
            this._disconnectSignalSafely(
                item._chContextMenuActor,
                item._chContextMenuOpenStateId,
            );
        }

        item._chContextMenuActor = null;
        item._chContextMenuOpenStateId = 0;
        item._chContextMenuOpen = false;

        if (item._chOpenDesktopFileMenuItem)
            item._chOpenDesktopFileMenuItem.visible = false;

        if (item._chHideAppMenuItem)
            item._chHideAppMenuItem.visible = false;

        item._chHiddenAppsController = null;
        this._restoreDiscreteGpuMenuHook(item);

        if (item._chOriginalPopupMenu) {
            if (item._chPopupMenuHadOwnProperty)
                item.popupMenu = item._chOriginalPopupMenu;
            else delete item.popupMenu;

            delete item._chOriginalPopupMenu;
            delete item._chPopupMenuHadOwnProperty;
        }
    }

    _ensureOpenDesktopFileMenuHook(item) {
        if (item._chOriginalPopupMenu || typeof item.popupMenu !== "function")
            return;

        item._chPopupMenuHadOwnProperty = Object.prototype.hasOwnProperty.call(
            item,
            "popupMenu",
        );
        item._chOriginalPopupMenu = item.popupMenu;

        const controller = this;
        const originalPopupMenu = item._chOriginalPopupMenu;
        item.popupMenu = function (...args) {
            const result = originalPopupMenu.apply(this, args);
            controller._ensureOpenDesktopFileMenu(this);
            controller._ensureHideAppMenu(this);
            controller._ensureDiscreteGpuMenuVisibility(this);
            controller._ensureContextMenuHoverHandler(this);
            return result;
        };
    }

    _ensureContextMenuHoverHandler(item) {
        const menu = item?._menu;

        if (!menu || !this._isActorUsable(menu)) return;

        if (item._chContextMenuActor !== menu) {
            this._disconnectSignalSafely(
                item._chContextMenuActor,
                item._chContextMenuOpenStateId,
            );

            item._chContextMenuActor = menu;

            item._chContextMenuOpenStateId = menu.connect(
                "open-state-changed",
                (_menu, isOpen) => {
                    if (!this._isActorUsable(item)) return;

                    item._chContextMenuOpen = isOpen;
                    this._syncIconHoverWithContextMenu(item, isOpen);
                },
            );
        }

        if (menu.isOpen && !item._chContextMenuOpen) {
            item._chContextMenuOpen = true;
            this._syncIconHoverWithContextMenu(item, true);
        }
    }

    _syncIconHoverWithContextMenu(item, menuOpen) {
        if (!this._isActorUsable(item)) return;

        const baseIcon = item.icon;
        const icon = baseIcon?.icon;

        if (!this._isActorUsable(icon)) return;

        let hovered = menuOpen;

        if (!menuOpen) {
            const [stageX, stageY] = global.get_pointer();
            const [valid, x, y] = icon.transform_stage_point(stageX, stageY);

            hovered =
                valid &&
                icon.visible &&
                x >= 0 &&
                y >= 0 &&
                x < icon.width &&
                y < icon.height;
        }

        item._chIconHovered = hovered;

        item.z_position = hovered
            ? this._hoverZPosition
            : 0;

        item._updateMultiline?.();

        const label = baseIcon.label;
        const namesMode = this._settings.get_string(
            "app-grid-names-visibility",
        );

        if (namesMode === "hover" && this._isActorUsable(label))
            this._animateLabelVisibility(item, hovered);

        this._animate(item, "hover", hovered);
    }

    _ensureOpenDesktopFileMenu(item) {
        const menu = item?._menu;
        if (!menu) return;

        const enabled = this._settings.get_boolean(
            "app-grid-show-open-desktop-file",
        );

        if (!item._chOpenDesktopFileMenuItem && !enabled) return;

        if (item._chOpenDesktopFileMenu !== menu) {
            const menuItem = new PopupMenu.PopupMenuItem(
                "Відкрити файл .desktop",
            );
            menuItem.connect("activate", () => {
                openDesktopFileForIcon(item);
                Main.overview.hide();
            });
            const items = menu._getMenuItems?.() ?? [];
            menu.addMenuItem(menuItem, Math.max(0, items.length - 1));

            item._chOpenDesktopFileMenu = menu;
            item._chOpenDesktopFileMenuItem = menuItem;
        }

        item._chOpenDesktopFileMenuItem.visible = enabled;
    }

    _ensureHideAppMenu(item) {
        const menu = item?._menu;
        if (!menu || !this._isActorUsable(menu)) return;
        if (item.has_style_class_name?.("app-folder")) return;

        const app = item.app;
        const appId = app?.get_id?.();
        if (!appId || !appId.endsWith(".desktop")) return;

        const enabled = this._settings.get_boolean("app-grid-show-hide-app");

        if (item._chHideAppMenu === menu && item._chHideAppMenuItem) {
            item._chHiddenAppsController = this._hiddenAppsController;
            item._chHideAppMenuItem.visible = enabled;
            return;
        }

        if (!enabled) return;

        const menuItem = new PopupMenu.PopupMenuItem("Приховати іконку");
        menuItem.connect("activate", () => {
            const currentApp = item.app;
            const currentAppId = currentApp?.get_id?.();
            if (!currentAppId) return;

            const sourcePath =
                currentApp.get_app_info?.()?.get_filename?.() ?? null;
            item._chHiddenAppsController?.hideApp(currentAppId, sourcePath);
        });
        item._chHiddenAppsController = this._hiddenAppsController;

        const items = menu._getMenuItems?.() ?? [];
        menu.addMenuItem(menuItem, Math.max(0, items.length - 1));
        item._chHideAppMenu = menu;
        item._chHideAppMenuItem = menuItem;
    }

    _ensureDiscreteGpuMenuVisibility(item) {
        const menu = item?._menu;

        if (!menu || !this._isActorUsable(menu)) return;

        if (!menu._onGpuMenuItem || typeof menu._updateGpuItem !== "function")
            return;

        if (
            item._chDiscreteGpuMenu !== menu ||
            menu._updateGpuItem !== item._chDiscreteGpuMenuWrappedUpdate
        ) {
            this._restoreDiscreteGpuMenuHook(item);

            const originalUpdate = menu._updateGpuItem;
            const hadOwnProperty = Object.prototype.hasOwnProperty.call(
                menu,
                "_updateGpuItem",
            );
            const controller = this;

            const wrappedUpdate = function (...args) {
                const result = originalUpdate.apply(this, args);

                controller._applyDiscreteGpuMenuVisibility(this);

                return result;
            };

            menu._updateGpuItem = wrappedUpdate;

            item._chDiscreteGpuMenu = menu;
            item._chDiscreteGpuMenuOriginalUpdate = originalUpdate;
            item._chDiscreteGpuMenuWrappedUpdate = wrappedUpdate;
            item._chDiscreteGpuMenuHadOwnUpdate = hadOwnProperty;
        }

        menu._updateGpuItem();
    }

    _applyDiscreteGpuMenuVisibility(menu) {
        const gpuMenuItem = menu?._onGpuMenuItem;

        if (!gpuMenuItem) return;

        const nativeVisibility = Boolean(gpuMenuItem.visible);
        const enabled = this._settings.get_boolean(
            "app-grid-show-discrete-gpu",
        );

        gpuMenuItem.visible = nativeVisibility && enabled;
    }

    _restoreDiscreteGpuMenuHook(item) {
        const menu = item?._chDiscreteGpuMenu;
        const originalUpdate = item?._chDiscreteGpuMenuOriginalUpdate;
        const wrappedUpdate = item?._chDiscreteGpuMenuWrappedUpdate;

        if (
            menu &&
            this._isActorUsable(menu) &&
            menu._updateGpuItem === wrappedUpdate
        ) {
            if (item._chDiscreteGpuMenuHadOwnUpdate)
                menu._updateGpuItem = originalUpdate;
            else delete menu._updateGpuItem;

            try {
                originalUpdate?.call(menu);
            } catch (_error) {}
        }

        delete item._chDiscreteGpuMenu;
        delete item._chDiscreteGpuMenuOriginalUpdate;
        delete item._chDiscreteGpuMenuWrappedUpdate;
        delete item._chDiscreteGpuMenuHadOwnUpdate;
    }

    _updateContextMenuItems() {
        const grid = this._appDisplay?._grid;
        if (!grid) return;

        for (let index = 0; index < grid.get_n_children(); index++) {
            const item = grid.get_child_at_index(index);
            if (item?._menu && !item.has_style_class_name?.("app-folder")) {
                this._ensureOpenDesktopFileMenu(item);
                this._ensureHideAppMenu(item);
                this._ensureDiscreteGpuMenuVisibility(item);
            }
        }
    }

    _removeFolderLongPressGesture(item) {
        if (!this._isActorUsable(item)) return;

        for (const action of item.get_actions?.() ?? []) {
            if (action instanceof Clutter.LongPressGesture) {
                item._chFolderLongPressGesture = action;
                this._removeActionSafely(item, action);
                break;
            }
        }
    }

}
