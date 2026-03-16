/**
 * CommandInterceptor — Protocol for pipeline interceptors.
 *
 * Each interceptor receives a command event and a mutable LoadContext,
 * performs its work, then calls `next()` to pass control to the next
 * interceptor in the chain. The last `next()` call invokes the terminal
 * action (actual decoder load).
 *
 * AnyObject constraint: interceptors are held as references in the pipeline.
 * @escaping next: supports future async interceptors (e.g., DRM key fetch).
 */
protocol CommandInterceptor: AnyObject {
    func intercept(
        event: AviationCommandEvent,
        context: LoadContext,
        next: @escaping () -> Void
    )
}
