import { Button } from "@salt-ds/core";
import { Prompt } from "@vuu-ui/vuu-ui-controls";
import { useEffect, useRef } from "react";
import { type Basket, isDraft } from "./basketModel";

const classBase = "tradingDeleteBasket";

export interface DeleteBasketPromptProps {
  basket: Basket;
  onCancel: () => void;
  onConfirm: () => void;
}

/**
 * "Are you sure" before a basket is deleted. Focus starts on the safe
 * button, Keep basket; Esc and the close button keep it too.
 */
export const DeleteBasketPrompt = ({
  basket,
  onCancel,
  onConfirm,
}: DeleteBasketPromptProps) => {
  const keepRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // after the Dialog has moved focus into itself
    const timer = setTimeout(() => keepRef.current?.focus(), 50);
    return () => clearTimeout(timer);
  }, []);
  return (
    <Prompt
      className={classBase}
      customAction={
        <>
          <Button
            appearance="bordered"
            onClick={onCancel}
            ref={keepRef}
            sentiment="neutral"
          >
            Keep basket
          </Button>
          <Button appearance="solid" onClick={onConfirm} sentiment="negative">
            Delete basket
          </Button>
        </>
      }
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
      open
      showCancelButton={false}
      showConfirmButton={false}
      status="error"
      title={`Delete ${basket.name}?`}
    >
      <p className={`${classBase}-text`}>
        {isDraft(basket)
          ? "This removes the draft, with its weights and settings. Nothing has been sent."
          : "This removes the basket and its results for everyone on its account. Its orders and fills stay."}{" "}
        It can't be undone.
      </p>
    </Prompt>
  );
};
