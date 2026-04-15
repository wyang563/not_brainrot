export function EmptyState({ message }: { message: string }) {
  return (
    <div
      data-testid="empty-state"
      className="flex flex-col items-center justify-center py-16 text-center text-muted-foreground"
    >
      <p className="text-sm">{message}</p>
    </div>
  );
}
