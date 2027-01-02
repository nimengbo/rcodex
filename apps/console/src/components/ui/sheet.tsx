"use client"

import * as React from "react"
import { Dialog as SheetPrimitive } from "@base-ui/react/dialog"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
import { XIcon } from "lucide-react"

function Sheet({ ...props }: SheetPrimitive.Root.Props) {
  return <SheetPrimitive.Root data-slot="sheet" {...props} />
}

function SheetTrigger({ ...props }: SheetPrimitive.Trigger.Props) {
  return <SheetPrimitive.Trigger data-slot="sheet-trigger" {...props} />
}

function SheetClose({ ...props }: SheetPrimitive.Close.Props) {
  return <SheetPrimitive.Close data-slot="sheet-close" {...props} />
}

function SheetPortal({ ...props }: SheetPrimitive.Portal.Props) {
  return <SheetPrimitive.Portal data-slot="sheet-portal" {...props} />
}

function SheetOverlay({
  className,
  disableBlur,
  ...props
}: SheetPrimitive.Backdrop.Props & { disableBlur?: boolean }) {
  void disableBlur
  return (
    <SheetPrimitive.Backdrop
      data-slot="sheet-overlay"
      className={cn(
        "fixed inset-0 z-50 bg-[var(--scrim)] transition-opacity duration-[var(--rc-motion-fast)] ease-[var(--rc-ease-out)] data-ending-style:pointer-events-none data-ending-style:opacity-0 data-ending-style:duration-[var(--rc-motion-fast)] data-ending-style:ease-[var(--rc-ease-exit)] data-starting-style:opacity-0 motion-reduce:transition-none",
        className
      )}
      {...props}
    />
  )
}

function SheetContent({
  className,
  children,
  side = "right",
  showCloseButton = true,
  disableBlur = true,
  ...props
}: SheetPrimitive.Popup.Props & {
  side?: "top" | "right" | "bottom" | "left"
  showCloseButton?: boolean
  /** 禁用背景模糊滤镜，改用纯色暗幕。 */
  disableBlur?: boolean
}) {
  return (
    <SheetPortal>
      <SheetOverlay disableBlur={disableBlur} />
      <SheetPrimitive.Popup
        data-slot="sheet-content"
        data-side={side}
        className={cn(
          "fixed z-50 flex min-h-0 flex-col gap-4 overflow-hidden border-0 bg-[var(--surface-l4)] text-sm text-popover-foreground shadow-[var(--rc-elev-l4)] transition-[translate,opacity] duration-[var(--rc-motion-spatial)] ease-[var(--rc-ease-out)] data-ending-style:pointer-events-none data-ending-style:duration-[var(--rc-motion-fast)] data-ending-style:ease-[var(--rc-ease-exit)] data-ending-style:opacity-0 data-starting-style:opacity-0 motion-reduce:transition-none data-[side=bottom]:inset-x-0 data-[side=bottom]:bottom-0 data-[side=bottom]:h-auto data-[side=bottom]:rounded-t-[var(--radius-2xl)] md:data-[side=bottom]:inset-x-3 md:data-[side=bottom]:bottom-3 md:data-[side=bottom]:rounded-[var(--radius-2xl)] data-[side=bottom]:data-ending-style:translate-y-[var(--rc-motion-shift-drawer)] data-[side=bottom]:data-starting-style:translate-y-[var(--rc-motion-shift-drawer)] data-[side=left]:inset-y-0 data-[side=left]:left-0 data-[side=left]:h-full data-[side=left]:w-3/4 data-[side=left]:data-ending-style:translate-x-[calc(var(--rc-motion-shift-drawer)*-1)] data-[side=left]:data-starting-style:translate-x-[calc(var(--rc-motion-shift-drawer)*-1)] data-[side=right]:inset-y-0 data-[side=right]:right-0 data-[side=right]:h-full data-[side=right]:w-full data-[side=right]:text-foreground data-[side=right]:data-ending-style:translate-x-[var(--rc-motion-shift-drawer)] data-[side=right]:data-starting-style:translate-x-[var(--rc-motion-shift-drawer)] data-[side=top]:inset-x-0 data-[side=top]:top-0 data-[side=top]:h-auto data-[side=top]:rounded-b-[var(--radius-2xl)] md:data-[side=top]:inset-x-3 md:data-[side=top]:top-3 md:data-[side=top]:rounded-[var(--radius-2xl)] data-[side=top]:data-ending-style:translate-y-[calc(var(--rc-motion-shift-drawer)*-1)] data-[side=top]:data-starting-style:translate-y-[calc(var(--rc-motion-shift-drawer)*-1)]",
          side === "left" &&
            "sm:max-w-sm md:data-[side=left]:inset-y-3 md:data-[side=left]:left-3 md:data-[side=left]:h-auto md:data-[side=left]:rounded-[var(--radius-2xl)]",
          side === "right" &&
            "sm:max-w-sm max-md:max-w-full max-md:data-[side=right]:w-full md:data-[side=right]:inset-y-3 md:data-[side=right]:right-3 md:data-[side=right]:h-auto md:data-[side=right]:rounded-[var(--radius-2xl)]",
          className
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          <SheetPrimitive.Close
            data-slot="sheet-close"
            render={
              <Button
                variant="ghost"
                className="absolute top-2.5 right-3.5 size-8 rounded-[var(--radius-lg)] text-muted-foreground hover:text-foreground"
                size="icon"
              />
            }
          >
            <XIcon />
            <span className="sr-only">Close</span>
          </SheetPrimitive.Close>
        )}
      </SheetPrimitive.Popup>
    </SheetPortal>
  )
}

function SheetHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-header"
      className={cn("flex min-h-[52px] shrink-0 flex-col justify-center gap-0.5 px-5 py-2.5 pr-14", className)}
      {...props}
    />
  )
}

function SheetFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-footer"
      className={cn("mt-auto flex flex-col gap-2 bg-transparent px-5 py-3.5", className)}
      {...props}
    />
  )
}

function SheetTitle({ className, ...props }: SheetPrimitive.Title.Props) {
  return (
    <SheetPrimitive.Title
      data-slot="sheet-title"
      className={cn(
        "font-heading text-[15px] font-semibold tracking-tight text-foreground",
        className
      )}
      {...props}
    />
  )
}

function SheetDescription({
  className,
  ...props
}: SheetPrimitive.Description.Props) {
  return (
    <SheetPrimitive.Description
      data-slot="sheet-description"
      className={cn("text-sm text-muted-foreground", className)}
      {...props}
    />
  )
}

export {
  Sheet,
  SheetTrigger,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetFooter,
  SheetTitle,
  SheetDescription,
}
