import Clutter from "gi://Clutter";
import GLib from "gi://GLib";
import Meta from "gi://Meta";

const GNOME_WORKSPACE_SWITCH_DURATION = 250;

export class AnimationSpeedController {
    constructor(settings, workspacesDisplay, appDisplay) {
        this._settings = settings;
        this._workspacesDisplay = workspacesDisplay;
        this._appDisplay = appDisplay;

        this._workspaceAdjustment = null;
        this._originalWorkspaceEase = null;
        this._patchedWorkspaceEase = null;

        this._appGrid = null;
        this._originalGridGoToPage = null;
        this._patchedGridGoToPage = null;
        this._hadOwnGridGoToPage = false;
    }

    enable() {
        this._patchWorkspaceSwitchDuration();
        this._patchAppGridPageSwitchDuration();
    }

    disable() {
        this._unpatchWorkspaceSwitchDuration();
        this._unpatchAppGridPageSwitchDuration();
    }

    _patchWorkspaceSwitchDuration() {
        const adjustment = this._workspacesDisplay?._scrollAdjustment;
        if (!adjustment || typeof adjustment.ease !== "function") return;

        this._workspaceAdjustment = adjustment;
        this._originalWorkspaceEase = adjustment.ease;

        const controller = this;
        this._patchedWorkspaceEase = function (value, params = {}) {
            const gestureActive = Boolean(
                controller._workspacesDisplay?._gestureActive,
            );
            if (
                !gestureActive &&
                params?.duration === GNOME_WORKSPACE_SWITCH_DURATION
            ) {
                return controller._originalWorkspaceEase.call(this, value, {
                    ...params,
                    duration: controller._settings.get_int(
                        "workspace-switch-duration",
                    ),
                });
            }

            return controller._originalWorkspaceEase.call(this, value, params);
        };

        adjustment.ease = this._patchedWorkspaceEase;
    }

    _unpatchWorkspaceSwitchDuration() {
        const adjustment = this._workspaceAdjustment;
        if (adjustment?.ease === this._patchedWorkspaceEase) {
            adjustment.ease = this._originalWorkspaceEase;
        }

        this._workspaceAdjustment = null;
        this._originalWorkspaceEase = null;
        this._patchedWorkspaceEase = null;
    }

    _patchAppGridPageSwitchDuration() {
        const grid = this._appDisplay?._grid;
        if (!grid || typeof grid.goToPage !== "function") return;

        this._appGrid = grid;
        this._originalGridGoToPage = grid.goToPage;
        this._hadOwnGridGoToPage = Object.prototype.hasOwnProperty.call(
            grid,
            "goToPage",
        );

        const controller = this;
        this._patchedGridGoToPage = function (pageIndex, animate = true) {
            if (pageIndex >= this.nPages) {
                throw new Error(`IconGrid does not have page ${pageIndex}`);
            }

            let newValue;
            let adjustment;
            switch (this.layout_manager.orientation) {
                case Clutter.Orientation.VERTICAL:
                    adjustment = this.vadjustment;
                    newValue = pageIndex * this.layout_manager.pageHeight;
                    break;
                case Clutter.Orientation.HORIZONTAL:
                    adjustment = this.hadjustment;
                    newValue = pageIndex * this.layout_manager.pageWidth;
                    break;
            }

            this._currentPage = pageIndex;

            if (!this.mapped) animate = false;

            global.compositor
                .get_laters()
                .add(Meta.LaterType.BEFORE_REDRAW, () => {
                    adjustment.ease(newValue, {
                        mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                        duration: animate
                            ? controller._settings.get_int(
                                  "app-grid-page-switch-duration",
                              )
                            : 0,
                    });
                    return GLib.SOURCE_REMOVE;
                });
        };

        grid.goToPage = this._patchedGridGoToPage;
    }

    _unpatchAppGridPageSwitchDuration() {
        const grid = this._appGrid;
        if (grid?.goToPage === this._patchedGridGoToPage) {
            if (this._hadOwnGridGoToPage) {
                grid.goToPage = this._originalGridGoToPage;
            } else {
                delete grid.goToPage;
            }
        }

        this._appGrid = null;
        this._originalGridGoToPage = null;
        this._patchedGridGoToPage = null;
        this._hadOwnGridGoToPage = false;
    }
}
