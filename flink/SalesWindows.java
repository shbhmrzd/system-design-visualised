import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import org.apache.flink.api.common.RuntimeExecutionMode;
import org.apache.flink.api.common.eventtime.*;
import org.apache.flink.api.java.tuple.Tuple3;
import org.apache.flink.streaming.api.datastream.*;
import org.apache.flink.streaming.api.environment.StreamExecutionEnvironment;
import org.apache.flink.streaming.api.windowing.assigners.TumblingEventTimeWindows;
import org.apache.flink.util.OutputTag;

// One shop, one partition. (Arrival number, event second, dollars).
// A zero-dollar control record advances event time without contributing a sale.
public class SalesWindows {
    static final List<Tuple3<Integer, Integer, Integer>> input = List.of(
        Tuple3.of(1, 2, 40), Tuple3.of(2, 8, 20), Tuple3.of(3, 10, 0),
        Tuple3.of(4, 6, 15), Tuple3.of(5, 16, 0), Tuple3.of(6, 9, 5));

    static class Clock implements WatermarkGenerator<Tuple3<Integer, Integer, Integer>> {
        public void onEvent(Tuple3<Integer, Integer, Integer> sale, long timestamp, WatermarkOutput out) {
            if (sale.f2 == 0) out.emitWatermark(new Watermark(timestamp));
        }
        public void onPeriodicEmit(WatermarkOutput out) {}
    }

    static String run(int graceSeconds) throws Exception {
        var env = StreamExecutionEnvironment.getExecutionEnvironment();
        env.setRuntimeMode(RuntimeExecutionMode.STREAMING);
        env.setParallelism(1);
        var clock = WatermarkStrategy.<Tuple3<Integer, Integer, Integer>>forGenerator(ctx -> new Clock())
            .withTimestampAssigner((sale, previous) -> sale.f1 * 1000L);
        var late = new OutputTag<Tuple3<Integer, Integer, Integer>>("too-late") {};
        var totals = env.fromData(input)
            .assignTimestampsAndWatermarks(clock)
            .filter(sale -> sale.f2 > 0)
            .keyBy(sale -> "shop")
            .window(TumblingEventTimeWindows.of(Duration.ofSeconds(10)))
            .allowedLateness(Duration.ofSeconds(graceSeconds))
            .sideOutputLateData(late)
            .sum(2);

        // Collect the two ordered streams separately. Their relative scheduling
        // can vary, so associate rejected sales with their original arrival IDs.
        var output = totals.map(row -> "total " + row.f2)
            .union(totals.getSideOutput(late).map(row -> "late " + row.f0));
        List<Integer> published = new ArrayList<>(), rejected = new ArrayList<>();
        try (var rows = output.executeAndCollect()) {
            while (rows.hasNext()) {
                var pair = rows.next().split(" ");
                (pair[0].equals("late") ? rejected : published).add(Integer.valueOf(pair[1]));
            }
        }
        return "{\"grace\": " + graceSeconds + ", \"totals\": " + published + ", \"lateIds\": " + rejected + "}";
    }

    public static void main(String[] args) throws Exception {
        var events = input.stream().map(row -> row.f2 == 0
            ? "{\"watermark\": " + row.f1 + "}"
            : "{\"second\": " + row.f1 + ", \"amount\": " + row.f2 + "}").toList();
        String strict = run(0), grace = run(5);
        System.out.println("{\n  \"events\": [" + String.join(", ", events) + "],\n  \"strict\": "
            + strict + ",\n  \"grace\": " + grace + "\n}");
    }
}
