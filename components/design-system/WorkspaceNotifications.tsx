"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { onAuthStateChanged } from "firebase/auth";
import { collection, limit, onSnapshot, orderBy, query } from "firebase/firestore";
import { Bell, CheckCheck } from "lucide-react";
import { auth, db } from "@/lib/firebase";

type NotificationItem = {
  id: string;
  title: string;
  body: string;
  targetPath: string;
  createdAt: string;
  readAt: string | null;
  shipmentReference?: string;
};

function dateLabel(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString("en-NG", {
    day: "numeric", month: "short", hour: "2-digit", minute: "2-digit",
  });
}

export function WorkspaceNotifications() {
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let stopListening: (() => void) | undefined;
    const stopAuth = onAuthStateChanged(auth, (user) => {
      stopListening?.();
      setItems([]);
      setError("");
      if (!user || !user.emailVerified) {
        setLoading(false);
        return;
      }
      setLoading(true);
      const inbox = query(
        collection(db, "userNotifications", user.uid, "items"),
        orderBy("createdAt", "desc"),
        limit(20),
      );
      stopListening = onSnapshot(inbox, (snapshot) => {
        setItems(snapshot.docs.map((document) => {
          const data = document.data();
          return {
            id: document.id,
            title: typeof data.title === "string" ? data.title : "Shipment update",
            body: typeof data.body === "string" ? data.body : "",
            targetPath: typeof data.targetPath === "string" && data.targetPath.startsWith("/") ? data.targetPath : "/",
            createdAt: typeof data.createdAt === "string" ? data.createdAt : "",
            readAt: typeof data.readAt === "string" ? data.readAt : null,
            shipmentReference: typeof data.shipmentReference === "string" ? data.shipmentReference : undefined,
          };
        }));
        setLoading(false);
        setError("");
      }, (listenerError) => {
        console.error("Real-time notification listener failed:", listenerError);
        setError("Notifications are temporarily unavailable.");
        setLoading(false);
      });
    });
    return () => {
      stopListening?.();
      stopAuth();
    };
  }, []);

  const unreadCount = useMemo(() => items.filter((item) => !item.readAt).length, [items]);

  async function openNotification(item: NotificationItem) {
    if (!item.readAt) {
      try {
        const user = auth.currentUser;
        if (user) {
          await fetch(`/api/notifications/${encodeURIComponent(item.id)}`, {
            method: "PATCH",
            headers: { Authorization: `Bearer ${await user.getIdToken()}` },
          });
        }
      } catch (readError) {
        console.error("Unable to mark notification as read:", readError);
      }
    }
    setOpen(false);
  }

  return (
    <div style={{ position: "relative", marginLeft: "auto", flexShrink: 0 }}>
      <button
        type="button"
        aria-label={unreadCount ? `Notifications, ${unreadCount} unread` : "Notifications"}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        style={{
          position: "relative", display: "inline-flex", alignItems: "center", justifyContent: "center",
          width: 42, height: 42, borderRadius: 12, border: "1px solid #dce4e8",
          background: "#fff", color: "#183b46", cursor: "pointer",
        }}
      >
        <Bell size={19} aria-hidden="true" />
        {unreadCount > 0 && (
          <span style={{
            position: "absolute", top: -5, right: -5, minWidth: 19, height: 19, padding: "0 5px",
            borderRadius: 20, background: "#d94841", color: "#fff", fontSize: 11,
            fontWeight: 700, lineHeight: "19px", textAlign: "center",
          }}>{unreadCount > 99 ? "99+" : unreadCount}</span>
        )}
      </button>
      {open && (
        <section
          aria-label="Notifications"
          style={{
            position: "absolute", zIndex: 80, top: 50, right: 0, width: "min(380px, calc(100vw - 32px))",
            maxHeight: 460, overflowY: "auto", border: "1px solid #dce4e8", borderRadius: 16,
            background: "#fff", boxShadow: "0 18px 48px rgba(17, 43, 52, .18)", color: "#183b46",
          }}
        >
          <header style={{
            display: "flex", alignItems: "center", justifyContent: "space-between",
            padding: "15px 17px", borderBottom: "1px solid #edf1f3",
          }}>
            <div>
              <strong style={{ display: "block", fontSize: 14 }}>Notifications</strong>
              <span style={{ color: "#71828a", fontSize: 12 }}>{unreadCount} unread</span>
            </div>
            <button type="button" onClick={() => setOpen(false)} aria-label="Close notifications"
              style={{ border: 0, background: "transparent", color: "#71828a", cursor: "pointer", fontSize: 20 }}>×</button>
          </header>
          {loading && <p style={{ padding: 18, color: "#71828a", fontSize: 13 }}>Loading notifications…</p>}
          {!loading && error && <p style={{ padding: 18, color: "#a33d38", fontSize: 13 }}>{error}</p>}
          {!loading && !error && items.length === 0 && (
            <div style={{ padding: "28px 18px", textAlign: "center" }}>
              <Bell size={24} style={{ color: "#8b9ba1", margin: "0 auto 9px" }} />
              <strong style={{ display: "block", fontSize: 13 }}>You’re all caught up</strong>
              <span style={{ color: "#71828a", fontSize: 12 }}>New shipment activity will appear here.</span>
            </div>
          )}
          {items.map((item) => (
            <Link
              key={item.id}
              href={item.targetPath}
              onClick={() => { void openNotification(item); }}
              style={{
                display: "block", padding: "13px 17px", textDecoration: "none", color: "inherit",
                borderBottom: "1px solid #edf1f3", background: item.readAt ? "#fff" : "#f1f8f8",
              }}
            >
              <span style={{ display: "flex", alignItems: "center", gap: 7, marginBottom: 4 }}>
                {!item.readAt && <span aria-label="Unread" style={{ width: 7, height: 7, borderRadius: 10, background: "#148477" }} />}
                <strong style={{ fontSize: 13 }}>{item.title}</strong>
              </span>
              <span style={{ display: "block", fontSize: 12, lineHeight: 1.45, color: "#53666e" }}>{item.body}</span>
              <span style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginTop: 7, color: "#87969b", fontSize: 11 }}>
                <span>{item.shipmentReference ?? "Shipment update"}</span>
                <span>{dateLabel(item.createdAt)}</span>
              </span>
            </Link>
          ))}
          {items.length > 0 && (
            <div style={{ padding: "10px 16px", display: "flex", alignItems: "center", gap: 6, color: "#71828a", fontSize: 11 }}>
              <CheckCheck size={14} /> Live updates are enabled while you’re signed in.
            </div>
          )}
        </section>
      )}
    </div>
  );
}
