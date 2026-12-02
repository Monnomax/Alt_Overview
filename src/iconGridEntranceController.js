import Clutter from "gi://Clutter";
import GLib from "gi://GLib";
import Meta from "gi://Meta";
import { ControlsState } from "resource:///org/gnome/shell/ui/overviewControls.js";
import { IconAnimator } from "./iconAnimations.js";

function _altIconEntranceSnapshot(actor) {
    if (!actor) return null;

    const read = (fn) => {
        try {
            return fn();
        } catch (_error) {
            return null;
        }
    };

    return {
        type: read(() => actor.constructor?.name),
        parent: read(() => actor.get_parent()?.constructor?.name),
        opacity: read(() => actor.opacity),
        scaleX: read(() => actor.scale_x),
        scaleY: read(() => actor.scale_y),
        visible: read(() => actor.visible),
        mapped: read(() => actor.mapped),
        destroyed: read(() => actor.is_destroyed?.() ?? false),
        opacityTransition: read(() =>
            Boolean(actor.get_transition?.("opacity")),
        ),
        scaleXTransition: read(() =>
            Boolean(actor.get_transition?.("scale-x")),
        ),
        scaleYTransition: read(() =>
            Boolean(actor.get_transition?.("scale-y")),
        ),
    };
}

const APP_GRID_EXIT_ANIMATION_DURATION = 250;

export class IconGridEntranceController {
    constructor(
        settings,
        appDisplay,
        controls,
        isActorUsable,
        getCurveDuration,
    ) {
        this._settings = settings;
        this._appDisplay = appDisplay;
        this._controls = controls;
        this._stateAdjustment = controls?._stateAdjustment ?? null;
        this._isActorUsable = isActorUsable;
        this._getCurveDuration = getCurveDuration;
        this._pending = false;
        this._shown = false;
        this._exiting = false;
        this._laterId = 0;

        this._stateChangedId =
            this._stateAdjustment?.connect("notify::value", () =>
                this._onOverviewStateChanged(),
            ) ?? 0;
        this._directionChangedId = settings.connect(
            "changed::app-grid-animation-direction",
            () => this._onOverviewStateChanged(),
        );
        this._displayVisibleId = appDisplay.connect("notify::visible", () =>
            this._onAppDisplayVisibilityChanged(),
        );

        this._onOverviewStateChanged();
        if (appDisplay.visible) this._onAppDisplayVisibilityChanged();
    }

    destroy() {
        if (this._stateChangedId && this._stateAdjustment) {
            this._stateAdjustment.disconnect(this._stateChangedId);
            this._stateChangedId = 0;
        }

        if (this._directionChangedId) {
            this._settings.disconnect(this._directionChangedId);
            this._directionChangedId = 0;
        }

        if (this._displayVisibleId) {
            this._appDisplay.disconnect(this._displayVisibleId);
            this._displayVisibleId = 0;
        }

        this._restoreActiveAnimationActors();

        this._pending = false;
        this._shown = false;
        this._cancelPending();
    }

    schedulePending() {
        if (
            !this._pending ||
            this._laterId ||
            !this._appDisplay?.visible ||
            this._controls?._searchController?.searchActive
        )
            return;

        const laters = global.compositor?.get_laters?.();
        if (!laters) {
            this._animatePending();
            return;
        }

        this._laterId = laters.add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._laterId = 0;
            this._animatePending();
            return GLib.SOURCE_REMOVE;
        });
    }

    _cancelPending() {
        if (!this._laterId) return;

        try {
            global.compositor?.get_laters?.()?.remove(this._laterId);
        } catch (_error) {}

        this._laterId = 0;
    }

    _onOverviewStateChanged() {
        const state = this._stateAdjustment?.getStateTransitionParams?.();
        const growInPlace =
            this._settings.get_string("app-grid-animation-direction") ===
            "grow-in-place";

        const shouldAnimateExit =
            growInPlace &&
            this._shown &&
            !this._exiting &&
            state?.initialState === ControlsState.APP_GRID &&
            state?.finalState === ControlsState.HIDDEN;

        if (shouldAnimateExit) {
            this._pending = false;
            this._shown = false;
            this._exiting = true;
            this._cancelPending();
            this._animateExit();
            return;
        }

        if (state?.finalState === ControlsState.APP_GRID) {
            this._exiting = false;
            if (!this._shown) this._restoreExitActors();
        } else if (
            state?.finalState !== ControlsState.HIDDEN ||
            !state?.transitioning
        ) {
            this._exiting = false;
        }

        const shouldAnimate =
            state?.finalState === ControlsState.APP_GRID && growInPlace;

        if (!shouldAnimate) {
            this._pending = false;
            this._shown = false;
            this._cancelPending();
            return;
        }

        if (this._shown) return;

        this._pending = true;
        if (
            this._appDisplay?.visible &&
            !this._controls?._searchController?.searchActive
        )
            this.schedulePending();
    }

    _onAppDisplayVisibilityChanged() {
        if (!this._appDisplay?.visible) {
            this._cancelPending();
            return;
        }

        this._onOverviewStateChanged();
    }

    _getGridAnimationActor(item) {
        const iconBin = item?.icon?._iconBin;
        return this._isActorUsable(iconBin) ? iconBin : null;
    }

    _getPageControlActors() {
        const appDisplay = this._appDisplay;
        const overlay = appDisplay?._chOverlayContainer;

        const navigation = overlay
            ?.get_children?.()
            .find((actor) => actor?.get_name?.() === "ch-page-navigation");

        const children = navigation?.get_children?.() ?? [];

        const previousButton = children.find(
            (actor) => actor?.get_name?.() === "ch-page-navigation-previous",
        );

        const nextButton = children.find(
            (actor) => actor?.get_name?.() === "ch-page-navigation-next",
        );

        return [previousButton, appDisplay?._pageIndicators, nextButton].filter(
            (actor, index, actors) =>
                this._isActorUsable(actor) && actors.indexOf(actor) === index,
        );
    }

    _cancelPageArrowMapWait(actor) {
        const signalId = actor?._chGridControlMappedSignalId;

        if (!signalId) return;

        try {
            actor.disconnect(signalId);
        } catch (_error) {}

        actor._chGridControlMappedSignalId = 0;
    }

    _animatePageControls(visible, duration) {
        for (const actor of this._getPageControlActors()) {
            actor._chGridControlAnimationGeneration =
                (actor._chGridControlAnimationGeneration ?? 0) + 1;

            const generation = actor._chGridControlAnimationGeneration;

            actor._chGridControlAnimationPending = false;
            actor.remove_transition("opacity");

            if (!actor.visible) continue;

            actor._chGridControlAnimationPending = true;

            if (visible) actor.opacity = 0;

            actor.ease({
                opacity: visible ? 255 : 0,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                duration,

                onComplete: () => {
                    if (
                        !this._isActorUsable(actor) ||
                        actor._chGridControlAnimationGeneration !== generation
                    )
                        return;

                    actor._chGridControlAnimationPending = false;
                },
            });
        }
    }

    _restoreAnimatedPageControls() {
        for (const actor of this._getPageControlActors()) {
            actor._chGridControlAnimationGeneration =
                (actor._chGridControlAnimationGeneration ?? 0) + 1;

            actor._chGridControlAnimationPending = false;
            actor.remove_transition("opacity");

            actor.opacity = actor.visible ? 255 : 0;
        }
    }

    _animateAlwaysVisibleLabel(item, visible, duration) {
        if (this._settings.get_string("app-grid-names-visibility") !== "always")
            return;

        const label = item?.icon?.label;
        if (!this._isActorUsable(label)) return;

        const generation = (item._chGridLabelAnimationGeneration ?? 0) + 1;

        item._chGridLabelAnimationGeneration = generation;
        item._chGridLabelAnimationPending = true;
        item._chGridLabelExitPending = !visible;

        item._chLabelOpacityGeneration =
            (item._chLabelOpacityGeneration ?? 0) + 1;

        label.remove_transition("opacity");

        if (visible) {
            label.opacity = 0;
            label.visible = true;
        } else if (!label.visible) {
            label.visible = true;
        }

        label.ease({
            opacity: visible ? 255 : 0,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            duration,

            onComplete: () => {
                if (
                    !this._isActorUsable(item) ||
                    !this._isActorUsable(label) ||
                    item._chGridLabelAnimationGeneration !== generation
                )
                    return;

                item._chGridLabelAnimationPending = false;

                if (visible) item._chGridLabelExitPending = false;
            },
        });
    }

    _restoreAnimatedLabel(item) {
        if (
            !item?._chGridLabelAnimationPending &&
            !item?._chGridLabelExitPending
        )
            return;

        const label = item.icon?.label;

        item._chGridLabelAnimationGeneration =
            (item._chGridLabelAnimationGeneration ?? 0) + 1;

        item._chGridLabelAnimationPending = false;
        item._chGridLabelExitPending = false;

        item._chLabelOpacityGeneration =
            (item._chLabelOpacityGeneration ?? 0) + 1;

        if (!this._isActorUsable(label)) return;

        label.remove_transition("opacity");
        label.visible = true;

        const mode = this._settings.get_string("app-grid-names-visibility");

        const shouldShow =
            mode === "always" ||
            (mode === "hover" && item._chIconHovered === true);

        label.opacity = shouldShow ? 255 : 0;
    }

    _restoreActiveAnimationActors() {
        this._restoreAnimatedPageControls();
        const grid = this._appDisplay?._grid;
        if (!grid) return;

        for (let index = 0; index < grid.get_n_children(); index++) {
            const item = grid.get_child_at_index(index);
            if (!this._isActorUsable(item)) continue;

            this._restoreAnimatedLabel(item);

            const actor = this._getGridAnimationActor(item);
            if (!this._isActorUsable(actor)) continue;

            if (
                !actor._chGridEntranceOpacityPending &&
                !actor._chGridExitPending
            )
                continue;

            actor._chGridEntranceGeneration =
                (actor._chGridEntranceGeneration ?? 0) + 1;
            actor._chGridEntranceOpacityPending = false;
            actor._chGridExitPending = false;

            IconAnimator.reset(actor);
        }
    }

    _animateExit() {
        const appDisplay = this._appDisplay;
        if (
            !appDisplay?.visible ||
            this._controls?._searchController?.searchActive
        )
            return;

        const grid = appDisplay._grid;
        if (!grid) return;

        const currentPage = Number.isInteger(grid.currentPage)
            ? grid.currentPage
            : 0;
        const pageItems = grid.getItemsAtPage?.(currentPage);
        const items =
            Array.isArray(pageItems) && pageItems.length > 0
                ? pageItems
                : Array.from({ length: grid.get_n_children() }, (_, index) =>
                      grid.get_child_at_index(index),
                  );

        this._animatePageControls(false, APP_GRID_EXIT_ANIMATION_DURATION);

        for (const item of items) {
            if (!this._isActorUsable(item) || item.visible === false) continue;

            const baseIcon = item.icon;
            const icon = baseIcon?.icon;
            if (!this._isActorUsable(icon)) continue;

            const animationActor = this._getGridAnimationActor(item);
            if (!this._isActorUsable(animationActor)) continue;

            const generation =
                (animationActor._chGridEntranceGeneration ?? 0) + 1;
            animationActor._chGridEntranceGeneration = generation;
            animationActor._chGridEntranceOpacityPending = false;
            animationActor._chGridExitPending = true;

            this._animateAlwaysVisibleLabel(
                item,
                false,
                APP_GRID_EXIT_ANIMATION_DURATION,
            );

            IconAnimator.scale(animationActor, {
                active: true,
                targetScale: 0.5,
                curveName: "Quad",
                inDuration: APP_GRID_EXIT_ANIMATION_DURATION,
                outDuration: APP_GRID_EXIT_ANIMATION_DURATION,
                startScale: 1.0,
            });

            animationActor.ease({
                opacity: 0,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                duration: APP_GRID_EXIT_ANIMATION_DURATION,
            });
        }
    }

    _restoreExitActors() {
        this._restoreAnimatedPageControls();
        const grid = this._appDisplay?._grid;
        if (!grid) return;

        for (let index = 0; index < grid.get_n_children(); index++) {
            const item = grid.get_child_at_index(index);
            if (!this._isActorUsable(item)) continue;

            this._restoreAnimatedLabel(item);

            const icon = item.icon?.icon;
            if (!this._isActorUsable(icon)) continue;

            const animationActor = this._getGridAnimationActor(item);
            if (!this._isActorUsable(animationActor)) continue;

            if (!animationActor._chGridExitPending) continue;

            animationActor._chGridEntranceGeneration =
                (animationActor._chGridEntranceGeneration ?? 0) + 1;
            animationActor._chGridEntranceOpacityPending = false;
            animationActor._chGridExitPending = false;
            IconAnimator.reset(animationActor);
        }
    }

    _animatePending() {
        if (!this._pending) return;

        const appDisplay = this._appDisplay;
        const state = this._stateAdjustment?.getStateTransitionParams?.();
        if (
            state?.finalState !== ControlsState.APP_GRID ||
            this._settings.get_string("app-grid-animation-direction") !==
                "grow-in-place"
        ) {
            this._pending = false;
            this._shown = false;
            this._cancelPending();
            return;
        }

        if (
            !appDisplay?.visible ||
            this._controls?._searchController?.searchActive
        )
            return;

        const grid = appDisplay._grid;
        if (!grid) return;

        const currentPage = Number.isInteger(grid.currentPage)
            ? grid.currentPage
            : 0;
        const pageItems = grid.getItemsAtPage?.(currentPage);
        const items =
            Array.isArray(pageItems) && pageItems.length > 0
                ? pageItems
                : Array.from({ length: grid.get_n_children() }, (_, index) =>
                      grid.get_child_at_index(index),
                  );

        if (items.length === 0) return;

        const curveName = this._settings.get_string(
            "app-grid-icon-hover-curve",
        );
        const duration = this._getCurveDuration(
            "app-grid-icon-hover-in-durations",
            curveName,
        );

        this._animatePageControls(true, duration);

        let animated = false;
        const diagnosticEntries = [];

        for (const item of items) {
            if (!this._isActorUsable(item) || item.visible === false) continue;

            const baseIcon = item.icon;
            const icon = baseIcon?.icon;
            if (!this._isActorUsable(icon)) continue;

            const animationActor = this._getGridAnimationActor(item);
            if (!this._isActorUsable(animationActor)) continue;

            let appName = "Unknown";
            try {
                appName = item.app?.get_name?.() ?? "Unknown";
            } catch (_error) {}

            const iconBin = item.icon?._iconBin;
            const overlay = item._chRunningOverlay;

            diagnosticEntries.push({
                app: appName,
                item,
                icon,
                iconBin,
                overlay:
                    overlay && this._isActorUsable(overlay) ? overlay : null,
                animationActor,
                start: {
                    icon: _altIconEntranceSnapshot(icon),
                    iconBin: _altIconEntranceSnapshot(iconBin),
                    overlay: _altIconEntranceSnapshot(overlay),
                    animationActor: _altIconEntranceSnapshot(animationActor),
                },
            });

            animationActor._chGridExitPending = false;
            const generation =
                (animationActor._chGridEntranceGeneration ?? 0) + 1;
            animationActor._chGridEntranceGeneration = generation;
            animationActor._chGridEntranceOpacityPending = true;
            animationActor.opacity = 0;

            this._animateAlwaysVisibleLabel(item, true, duration);

            IconAnimator.scale(animationActor, {
                active: true,
                targetScale: 1.0,
                curveName,
                inDuration: duration,
                outDuration: duration,
                startScale: 0.5,
            });

            animationActor.ease({
                opacity: 255,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                duration,
                onComplete: () => {
                    if (
                        !this._isActorUsable(animationActor) ||
                        animationActor._chGridEntranceGeneration !== generation
                    )
                        return;

                    animationActor._chGridEntranceOpacityPending = false;
                    animationActor.opacity = 255;
                },
            });

            animated = true;
        }

        if (animated) {
            this._pending = false;
            this._shown = true;
        }

        if (diagnosticEntries.length > 0) {
            GLib.timeout_add(
                GLib.PRIORITY_DEFAULT,
                Math.max(1000, duration + 700),
                () => {
                    if (!this._shown || this._exiting)
                        return GLib.SOURCE_REMOVE;

                    const records = diagnosticEntries.map((entry) => {
                        const read = (fn) => {
                            try {
                                return fn();
                            } catch (_error) {
                                return null;
                            }
                        };

                        const currentIcon = read(() => entry.item?.icon?.icon);

                        const overlayCandidate = read(
                            () => entry.item?._chRunningOverlay,
                        );

                        const currentOverlay =
                            overlayCandidate &&
                            this._isActorUsable(overlayCandidate)
                                ? overlayCandidate
                                : null;

                        const currentIconBin = read(
                            () => entry.item?.icon?._iconBin,
                        );

                        const currentActor = this._isActorUsable(currentIconBin)
                            ? currentIconBin
                            : (currentOverlay ?? currentIcon);

                        const animationState = _altIconEntranceSnapshot(
                            entry.animationActor,
                        );
                        const iconState = _altIconEntranceSnapshot(currentIcon);
                        const iconBinState =
                            _altIconEntranceSnapshot(currentIconBin);
                        const overlayState =
                            _altIconEntranceSnapshot(currentOverlay);

                        const changes = [];
                        const issues = [];

                        if (entry.icon !== currentIcon)
                            changes.push("icon-reference-changed");

                        if (entry.iconBin !== currentIconBin)
                            changes.push("icon-bin-reference-changed");

                        const overlayChanged = entry.overlay !== currentOverlay;

                        if (entry.animationActor !== currentActor)
                            changes.push("animation-actor-changed");

                        if (!this._isActorUsable(entry.animationActor))
                            issues.push("animation-actor-unusable");

                        const lowOpacity = (state) =>
                            Number.isFinite(state?.opacity) &&
                            state.opacity < 250;

                        const reducedScale = (state) =>
                            [state?.scaleX, state?.scaleY].some(
                                (value) =>
                                    Number.isFinite(value) && value < 0.95,
                            );

                        if (lowOpacity(animationState))
                            issues.push("animation-actor-opacity-low");

                        if (lowOpacity(iconState))
                            issues.push("icon-opacity-low");

                        if (lowOpacity(overlayState))
                            issues.push("overlay-opacity-low");

                        if (reducedScale(animationState))
                            issues.push("animation-actor-scale-low");

                        if (reducedScale(iconState))
                            issues.push("icon-scale-low");

                        const overlayIcon = read(
                            () => entry.item?._chRunningOverlayIcon,
                        );

                        if (currentOverlay && overlayIcon !== currentIcon)
                            issues.push("overlay-icon-mismatch");

                        if (
                            currentOverlay &&
                            read(() => currentIcon?.get_parent()) !==
                                currentOverlay
                        )
                            issues.push("icon-not-child-of-overlay");

                        return {
                            app: entry.app,
                            issues,
                            changes,
                            overlayChanged,
                            start: entry.start,
                            after: {
                                animationActor: animationState,
                                icon: iconState,
                                iconBin: iconBinState,
                                overlay: overlayState,
                            },
                        };
                    });

                    const affected = records.filter(
                        (record) =>
                            record.issues.length > 0 ||
                            record.changes.length > 0,
                    );

                    console.log(
                        `[ALT_ICON_ENTRANCE_DIAG] ${JSON.stringify({
                            checked: records.length,
                            affected: affected.length,
                            records: affected.length
                                ? affected.slice(0, 20)
                                : records.slice(0, 5),
                        })}`,
                    );

                    return GLib.SOURCE_REMOVE;
                },
            );
        }
    }
}
