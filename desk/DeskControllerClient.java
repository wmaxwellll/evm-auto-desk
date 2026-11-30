import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;

public class DeskControllerClient {
    private final String statusUrl;
    private final String controlUrl;
    private final String token;
    private final HttpClient http;

    public DeskControllerClient(String statusUrl, String controlUrl, String token) {
        this.statusUrl = statusUrl.replaceAll("/+$", "");
        this.controlUrl = controlUrl.replaceAll("/+$", "");
        this.token = token == null ? "" : token.trim();
        this.http = HttpClient.newBuilder()
                .connectTimeout(Duration.ofSeconds(5))
                .build();
    }

    public String getStatus() throws Exception {
        return send("GET", statusUrl + "/status", null, false);
    }

    public String getRule() throws Exception {
        return send("GET", controlUrl + "/rule", null, false);
    }

    public String updateRule(String jsonBody) throws Exception {
        return send("POST", controlUrl + "/rule", jsonBody == null ? "{}" : jsonBody, true);
    }

    public String kill(String reason) throws Exception {
        String safeReason = (reason == null || reason.isBlank())
                ? "manual_kill_switch"
                : reason.replace("\"", "\\\"");
        return send("POST", controlUrl + "/kill", "{\"reason\":\"" + safeReason + "\"}", true);
    }

    private String send(String method, String url, String body, boolean auth) throws Exception {
        HttpRequest.Builder builder = HttpRequest.newBuilder()
                .uri(URI.create(url))
                .timeout(Duration.ofSeconds(5))
                .header("Accept", "application/json");

        if (auth) {
            if (token.isEmpty()) {
                throw new IllegalStateException("Missing DESK_API_TOKEN for authenticated request");
            }
            builder.header("Authorization", "Bearer " + token);
        }

        if ("POST".equalsIgnoreCase(method)) {
            builder.header("Content-Type", "application/json");
            builder.POST(HttpRequest.BodyPublishers.ofString(body == null ? "{}" : body));
        } else {
            builder.GET();
        }

        HttpResponse<String> res = http.send(builder.build(), HttpResponse.BodyHandlers.ofString());
        if (res.statusCode() < 200 || res.statusCode() >= 300) {
            throw new RuntimeException(method + " " + url + " failed (" + res.statusCode() + "): " + res.body());
        }
        return res.body();
    }

    public static void main(String[] args) throws Exception {
        String statusUrl = System.getenv().getOrDefault("DESK_STATUS_URL", "http://127.0.0.1:8787");
        String controlUrl = System.getenv().getOrDefault("DESK_CONTROL_URL", "http://127.0.0.1:8788");
        String token = System.getenv().getOrDefault("DESK_API_TOKEN", "");

        DeskControllerClient client = new DeskControllerClient(statusUrl, controlUrl, token);
        String action = args.length > 0 ? args[0] : "status";

        switch (action) {
            case "status" -> System.out.println(client.getStatus());
            case "rule" -> System.out.println(client.getRule());
            case "update-rule" -> {
                String payload = args.length > 1 ? args[1] : "{\"enabled\":false}";
                System.out.println(client.updateRule(payload));
            }
            case "kill" -> {
                String reason = args.length > 1 ? args[1] : "termux_java_kill";
                System.out.println(client.kill(reason));
            }
            default -> throw new IllegalArgumentException("Usage: java DeskControllerClient [status|rule|update-rule '<json>'|kill '<reason>']");
        }
    }
}
