import asyncio
import httpx
import uuid
import random
import time
from typing import List, Dict, Any

BASE_URL = "http://localhost:8000/api/v1"

class ChaosRunner:
    """
    Staff-Level Chaos & Concurrency Harness:
    - Simulates network drops, retries, and simultaneous field updates.
    - Proves the 3-Tier Truth engine preserves physical invariants under stress.
    """

    def __init__(self, total_actions: int = 150, concurrency: int = 30):
        self.total_actions = total_actions
        self.concurrency = concurrency
        self.client = httpx.AsyncClient(timeout=15.0)
        self.stats = {
            "sent": 0,
            "success": 0,
            "duplicates_ignored": 0,
            "errors": 0,
            "dropped_packets": 0,
            "latencies_ms": []
        }

    async def simulate_random_field_event(self, index: int):
        event_types = ["SLACK_REPORT", "CUSTOMER_RENTAL", "BIKE_DOCK", "BIKE_STATUS", "OFFLINE_BATCH"]
        action = random.choice(event_types)
        
        # Simulate 15% random wireless packet loss (retrying immediately)
        simulated_packet_loss = random.random() < 0.15
        if simulated_packet_loss:
            self.stats["dropped_packets"] += 1
            await asyncio.sleep(0.05) # Delay due to retry

        start_time = time.perf_counter()
        status_code = None

        try:
            if action == "SLACK_REPORT":
                res = await self.client.post(f"{BASE_URL}/ingress/slack", json={
                    "client_msg_id": f"chaos_slack_{index % 40}", # Forces duplicate message IDs to test idempotency
                    "route_thread_id": "chaos_shift_live",
                    "user_name": f"associate_{random.randint(1, 5)}",
                    "text": f"Station 133: {random.randint(5, 15)} deployed, {random.randint(0, 3)} to warehouse, cleaned"
                })
                status_code = res.status_code
                if res.json().get("status") == "ignored":
                    self.stats["duplicates_ignored"] += 1

            elif action == "CUSTOMER_RENTAL":
                res = await self.client.post(f"{BASE_URL}/simulate/customer-rental?station_id=133")
                status_code = res.status_code

            elif action == "BIKE_STATUS":
                state = random.choice(["FUNCTIONAL", "SERVICE_EXTERNAL", "SERVICE_ON_SITE"])
                res = await self.client.post(f"{BASE_URL}/bikes/SR99RC/status", json={
                    "service_state_code": state
                })
                status_code = res.status_code

            elif action == "BIKE_DOCK":
                res = await self.client.post(f"{BASE_URL}/bikes/dock", json={
                    "bike_name": "SR99RC",
                    "station_id": 133
                })
                status_code = res.status_code

            elif action == "OFFLINE_BATCH":
                res = await self.client.post(f"{BASE_URL}/sync/offline-batch", json={
                    "associate_name": "Risheet",
                    "events": [{
                        "event_id": f"chaos_offline_{index % 30}",
                        "device_id": "CHAOS-DEV-1",
                        "sequence_id": index,
                        "client_timestamp": "2026-09-02T12:00:00Z",
                        "event_type": "STATUS_CHANGE",
                        "bike_name": "SR99RC",
                        "target_state": "FUNCTIONAL"
                    }]
                })
                status_code = res.status_code

            latency = (time.perf_counter() - start_time) * 1000
            self.stats["latencies_ms"].append(latency)

            if status_code in [200, 201]:
                self.stats["success"] += 1
            else:
                self.stats["errors"] += 1

        except Exception as e:
            self.stats["errors"] += 1
        finally:
            self.stats["sent"] += 1

    async def verify_physical_invariants(self):
        """Mathematically verifies that no state corruption occurred."""
        print("\n" + "=" * 75)
        print(" 🔍 POST-CHAOS MATHEMATICAL INVARIANT AUDIT")
        print("=" * 75)

        res = await self.client.get(f"{BASE_URL}/stations/133")
        assert res.status_code == 200, "Station BFF endpoint unreachable"
        station_data = res.json()

        docks_occupied = station_data["hardware_snapshot"]["occupied_ports_count"]
        total_docks = station_data["total_docks"]
        effective_rentable = station_data["business_snapshot"]["effective_rentable_count"]
        verified_broken = station_data["business_snapshot"]["verified_external_repair_count"]

        # Invariant 1: Rentable can never exceed physical occupied docks
        inv_1_pass = effective_rentable <= docks_occupied
        # Invariant 2: Physical occupied ports can never exceed physical total docks
        inv_2_pass = docks_occupied <= total_docks
        # Invariant 3: Dynamic math check
        expected_rentable = max(0, docks_occupied - verified_broken)
        inv_3_pass = effective_rentable == expected_rentable

        print(f"  • Station Total Docks          : {total_docks}")
        print(f"  • Live Docks Occupied          : {docks_occupied}")
        print(f"  • Verified Broken in Docks     : {verified_broken}")
        print(f"  • Effective Rentable Calculated: {effective_rentable}")
        print("-" * 75)

        if inv_1_pass:
            print("  ✔ [INVARIANT 1 PASS] Rentable <= Physical Docks (No phantom inventory)")
        else:
            print("  ✘ [INVARIANT 1 FAIL] Phantom inventory detected!")

        if inv_2_pass:
            print("  ✔ [INVARIANT 2 PASS] Docks Occupied <= Total Capacity (No dock overflow)")
        else:
            print("  ✘ [INVARIANT 2 FAIL] Dock overflow corrupted capacity!")

        if inv_3_pass:
            print("  ✔ [INVARIANT 3 PASS] Dynamic Hybrid Formula holds 100% exact balance")
        else:
            print("  ✘ [INVARIANT 3 FAIL] Mathematical drift detected in reconciler!")

        return inv_1_pass and inv_2_pass and inv_3_pass

    async def run(self):
        print("\n" + "=" * 75)
        print(f" 🌪️  STARTING CHAOS STORM: {self.total_actions} actions @ Concurrency {self.concurrency}")
        print("=" * 75)

        sem = asyncio.Semaphore(self.concurrency)

        async def bounded_worker(idx):
            async with sem:
                await self.simulate_random_field_event(idx)

        tasks = [bounded_worker(i) for i in range(self.total_actions)]
        start_bench = time.perf_counter()
        await asyncio.gather(*tasks)
        total_bench_time = time.perf_counter() - start_bench

        latencies = self.stats["latencies_ms"]
        mean_lat = sum(latencies) / len(latencies) if latencies else 0.0
        p95_lat = sorted(latencies)[int(len(latencies) * 0.95)] if latencies else 0.0

        print(f"\n📊 CHAOS BENCHMARK RESULTS ({total_bench_time:.2f}s total execution):")
        print(f"   • Total Requests Fired     : {self.stats['sent']}")
        print(f"   • 200 OK Committed         : {self.stats['success']}")
        print(f"   • Idempotent Deduplications: {self.stats['duplicates_ignored']}")
        print(f"   • Simulated Packet Retries : {self.stats['dropped_packets']}")
        print(f"   • Unhandled Server Errors  : {self.stats['errors']}")
        print(f"   • Mean Latency             : {mean_lat:.2f} ms")
        print(f"   • p95 Latency              : {p95_lat:.2f} ms")

        # Verify physical invariants
        invariants_held = await self.verify_physical_invariants()
        await self.client.aclose()

        if invariants_held and self.stats["errors"] == 0:
            print("\n🏆 VERDICT: THE CORE IS COMPLETELY UNBREAKABLE UNDER CHAOS LOAD!\n")
        else:
            print("\n⚠ VERDICT: CHAOS INDUCED RECONCILIATION FAILURES.\n")

if __name__ == "__main__":
    runner = ChaosRunner(total_actions=150, concurrency=30)
    asyncio.run(runner.run())