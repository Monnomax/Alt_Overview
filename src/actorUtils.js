import GObject from "gi://GObject";

export function isActorUsable(actor) {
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

export function disconnectSignalSafely(actor, handlerId) {
    if (!handlerId || !isActorUsable(actor)) return;

    try {
        if (GObject.signal_handler_is_connected(actor, handlerId))
            actor.disconnect(handlerId);
    } catch (_error) {}
}

export function removeActionSafely(actor, action) {
    if (!action || !isActorUsable(actor)) return;

    try {
        const actions = actor.get_actions?.();
        if (!actions || actions.includes(action))
            actor.remove_action(action);
    } catch (_error) {}
}
