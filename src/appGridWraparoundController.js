import Clutter from "gi://Clutter";
import St from "gi://St";

const APP_GRID_DEFAULT_DURATION = 250;
const WRAPAROUND_DEFAULT_DURATION = 250;

function getPageCount(grid) {
    if (!grid) return 0;

    return typeof grid.nPages === "function"
        ? grid.nPages()
        : (grid.nPages ?? 0);
}

export class AppGridWraparoundController {
    constructor(settings, appDisplay) {
        this._settings = settings;
        this._appDisplay = appDisplay;
        this._swipeTracker = appDisplay?._swipeTracker ?? null;

        this._swipeBeginId = 0;
        this._swipeUpdateId = 0;
        this._swipeEndId = 0;
        this._pagesChangedId = 0;
        this._modeChangedId = 0;

        this._visual = null;
        this._swipeState = null;
        this._programmaticTransition = false;
    }

    enable() {
        const tracker = this._swipeTracker;
        if (tracker) {
            this._swipeBeginId = tracker.connect("begin", (_tracker, monitor) =>
                this._onSwipeBegin(_tracker, monitor),
            );
            this._swipeUpdateId = tracker.connect(
                "update",
                (_tracker, progress) => this._onSwipeUpdate(progress),
            );
            this._swipeEndId = tracker.connect(
                "end",
                (_tracker, duration, endProgress) =>
                    this._onSwipeEnd(duration, endProgress),
            );
        }

        const grid = this._appDisplay?._grid;
        if (grid) {
            this._pagesChangedId = grid.connect("pages-changed", () => {
                this._swipeState = null;
                this._programmaticTransition = false;
                this._cancelVisuals();
            });
        }

        this._modeChangedId = this._settings.connect(
            "changed::app-grid-wraparound-mode",
            () => {
                if (
                    this._settings.get_string("app-grid-wraparound-mode") !==
                    "seamless"
                ) {
                    this._swipeState = null;
                    this._programmaticTransition = false;
                    this._cancelVisuals();
                }
            },
        );
    }

    disable() {
        const tracker = this._swipeTracker;
        if (tracker) {
            for (const [id, field] of [
                [this._swipeBeginId, "_swipeBeginId"],
                [this._swipeUpdateId, "_swipeUpdateId"],
                [this._swipeEndId, "_swipeEndId"],
            ]) {
                if (!id) continue;
                try {
                    tracker.disconnect(id);
                } catch (_error) {}
                this[field] = 0;
            }
        }

        const grid = this._appDisplay?._grid;
        if (this._pagesChangedId && grid) {
            try {
                grid.disconnect(this._pagesChangedId);
            } catch (_error) {}
            this._pagesChangedId = 0;
        }

        if (this._modeChangedId) {
            this._settings.disconnect(this._modeChangedId);
            this._modeChangedId = 0;
        }

        this._swipeState = null;
        this._programmaticTransition = false;
        this._cancelVisuals();
    }

    handlePageRequest(appDisplay, pageNumber, originalGoToPage) {
        if (
            this._settings.get_string("app-grid-wraparound-mode") !== "seamless"
        )
            return false;

        const grid = appDisplay?._grid;
        const nPages = getPageCount(grid);
        if (nPages <= 1) return false;

        const currentPage = grid.currentPage ?? 0;
        let direction = 0;
        let targetPage = -1;

        if (currentPage === 0 && pageNumber === -1) {
            direction = -1;
            targetPage = nPages - 1;
        } else if (currentPage === nPages - 1 && pageNumber === nPages) {
            direction = 1;
            targetPage = 0;
        } else {
            return false;
        }

        if (this._swipeState) {
            const state = this._swipeState;
            if (state.virtualPage === pageNumber) {
                this._commitPage(targetPage, originalGoToPage);
                return true;
            }
        }

        if (this._programmaticTransition) return true;

        const visual = this._createVisualPage(currentPage, direction);
        if (!visual) {
            originalGoToPage.call(appDisplay, targetPage, false);
            return true;
        }

        this._programmaticTransition = true;
        const offset = -direction * visual.pageSize;
        const pageSwitchDuration = Math.round(
            (this._settings.get_int("app-grid-page-switch-duration") /
                APP_GRID_DEFAULT_DURATION) *
                WRAPAROUND_DEFAULT_DURATION,
        );
        this._easeVisualOffset(offset, pageSwitchDuration, () => {
            this._commitPage(targetPage, originalGoToPage);
        });
        return true;
    }

    _onSwipeBegin(tracker, monitor) {
        if (this._visual || this._programmaticTransition) return;

        if (
            this._settings.get_string("app-grid-wraparound-mode") !==
                "seamless" ||
            this._appDisplay?._folderOpen ||
            !tracker?._snapPoints?.length
        )
            return;

        const grid = this._appDisplay?._grid;
        const adjustment = this._appDisplay?._adjustment;
        const nPages = getPageCount(grid);
        if (!grid || !adjustment || nPages <= 1) return;

        const currentPage = grid.currentPage ?? 0;
        if (currentPage !== 0 && currentPage !== nPages - 1) return;

        const direction = currentPage === 0 ? -1 : 1;
        const visual = this._createVisualPage(currentPage, direction);
        if (!visual) return;

        const pageSize = adjustment.page_size;
        if (pageSize <= 0) {
            this._cancelVisuals();
            return;
        }

        const progress = adjustment.value / pageSize;
        const snapPoints = Array.from(
            { length: nPages },
            (_value, index) => index,
        );
        snapPoints.unshift(-1);
        snapPoints.push(nPages);

        tracker.confirmSwipe(
            tracker.distance,
            snapPoints,
            progress,
            Math.round(progress),
        );

        this._swipeState = {
            startPage: currentPage,
            virtualPage: currentPage + direction,
            direction,
            nPages,
            pageSize: visual.pageSize,
        };
    }

    _onSwipeUpdate(progress) {
        const state = this._swipeState;
        if (!state || !this._visual) return;

        let fraction = 0;
        if (state.direction < 0 && progress < 0) {
            fraction = Math.clamp(-progress, 0, 1);
        } else if (state.direction > 0 && progress > state.nPages - 1) {
            fraction = Math.clamp(progress - (state.nPages - 1), 0, 1);
        }

        this._setVisualOffset(-state.direction * fraction * state.pageSize);
    }

    _onSwipeEnd(duration, endProgress) {
        const state = this._swipeState;
        if (!state || !this._visual) return;

        if (endProgress === state.virtualPage) {
            state.settling = true;
            this._easeVisualOffset(-state.direction * state.pageSize, duration);
            return;
        }

        this._easeVisualOffset(0, duration, () => {
            if (this._swipeState === state) {
                this._swipeState = null;
                this._cancelVisuals();
            }
        });
    }

    _createVisualPage(currentPage, direction) {
        this._cancelVisuals();

        const appDisplay = this._appDisplay;
        const grid = appDisplay?._grid;
        const scrollView = appDisplay?._scrollView;
        const adjustment = appDisplay?._adjustment;
        const overlay = appDisplay?._chOverlayContainer;
        const nPages = getPageCount(grid);
        const vertical =
            this._settings.get_string("app-grid-scroll-direction") ===
            "vertical";

        if (!grid || !scrollView || !adjustment || !overlay || nPages <= 1)
            return null;

        const pageSize = adjustment.page_size;
        if (!Number.isFinite(pageSize) || pageSize <= 0) return null;

        let clipContainer = scrollView;
        while (clipContainer && clipContainer.get_parent?.() !== overlay) {
            clipContainer = clipContainer.get_parent?.();
        }
        if (!clipContainer || clipContainer.get_parent?.() !== overlay)
            return null;

        const sourcePage = direction > 0 ? 0 : nPages - 1;
        let sourceItems = [];
        try {
            sourceItems = grid.getItemsAtPage(sourcePage) ?? [];
        } catch (_error) {
            return null;
        }
        sourceItems = sourceItems.filter(
            (item) => item?.visible && !item._destroyed,
        );
        if (sourceItems.length === 0) return null;

        const [overlayX, overlayY] = overlay.get_transformed_position();
        const [containerX, containerY] =
            clipContainer.get_transformed_position();
        const [containerWidth, containerHeight] =
            clipContainer.get_transformed_size();

        const layer = new St.Widget({
            name: "ch-app-grid-wraparound-clones",
            layout_manager: new Clutter.FixedLayout(),
            reactive: false,
            clip_to_allocation: true,
            x_expand: false,
            y_expand: false,
            x_align: Clutter.ActorAlign.START,
            y_align: Clutter.ActorAlign.START,
        });
        overlay.add_child(layer);
        layer.set_position(containerX - overlayX, containerY - overlayY);
        layer.set_size(containerWidth, containerHeight);

        const clones = [];
        const scrollOffset = adjustment.value;

        try {
            for (const item of sourceItems) {
                const [itemX, itemY] = item.get_transformed_position();
                const [itemWidth, itemHeight] = item.get_size();
                const localX =
                    itemX -
                    containerX +
                    (vertical ? 0 : scrollOffset - sourcePage * pageSize);
                const localY =
                    itemY -
                    containerY +
                    (vertical ? scrollOffset - sourcePage * pageSize : 0);

                const clone = new Clutter.Clone({ source: item });
                clone.reactive = false;
                clone.opacity = item.opacity;
                clone.set_size(itemWidth, itemHeight);
                clone.set_scale(item.scale_x, item.scale_y);
                clone.set_position(
                    localX + (vertical ? 0 : direction * pageSize),
                    localY + (vertical ? direction * pageSize : 0),
                );
                layer.add_child(clone);
                clones.push(clone);
            }
        } catch (_error) {
            layer.destroy();
            return null;
        }

        this._visual = {
            grid,
            adjustment,
            layer,
            clones,
            vertical,
            pageSize,
            baseTranslationX: grid.translation_x,
            baseTranslationY: grid.translation_y,
        };
        return this._visual;
    }

    _setVisualOffset(offset) {
        const visual = this._visual;
        if (!visual) return;

        visual.grid.translation_x =
            visual.baseTranslationX + (visual.vertical ? 0 : offset);
        visual.grid.translation_y =
            visual.baseTranslationY + (visual.vertical ? offset : 0);

        for (const clone of visual.clones) {
            clone.translation_x = visual.vertical ? 0 : offset;
            clone.translation_y = visual.vertical ? offset : 0;
        }
    }

    _easeVisualOffset(offset, duration, onComplete = null) {
        const visual = this._visual;
        if (!visual) {
            onComplete?.();
            return;
        }

        const properties = {
            translation_x: visual.vertical
                ? visual.baseTranslationX
                : visual.baseTranslationX + offset,
            translation_y: visual.vertical
                ? visual.baseTranslationY + offset
                : visual.baseTranslationY,
            duration: Math.max(0, duration),
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
        };

        if (onComplete) properties.onComplete = onComplete;
        visual.grid.ease(properties);

        for (const clone of visual.clones) {
            clone.ease({
                translation_x: visual.vertical ? 0 : offset,
                translation_y: visual.vertical ? offset : 0,
                duration: Math.max(0, duration),
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            });
        }
    }

    _commitPage(targetPage, originalGoToPage) {
        const visual = this._visual;
        if (!visual) return;

        try {
            originalGoToPage.call(this._appDisplay, targetPage, false);
            visual.adjustment.remove_transition("value");
            visual.adjustment.value = targetPage * visual.pageSize;
            this._appDisplay?._pageIndicators?.setCurrentPosition?.(targetPage);
        } finally {
            this._swipeState = null;
            this._programmaticTransition = false;
            this._cancelVisuals();
        }
    }

    _cancelVisuals() {
        const visual = this._visual;
        if (!visual) return;

        try {
            visual.grid.remove_transition("translation_x");
            visual.grid.remove_transition("translation_y");
            visual.grid.translation_x = visual.baseTranslationX;
            visual.grid.translation_y = visual.baseTranslationY;
        } catch (_error) {}

        for (const clone of visual.clones) {
            try {
                clone.remove_transition("translation_x");
                clone.remove_transition("translation_y");
            } catch (_error) {}
        }

        try {
            visual.layer.destroy();
        } catch (_error) {}

        this._visual = null;
    }
}
