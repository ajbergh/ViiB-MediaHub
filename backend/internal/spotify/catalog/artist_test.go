package catalog

import (
	"strings"
	"testing"
	"unicode/utf8"
)

func TestArtistBiographyText(t *testing.T) {
	markup := "<p>Composer &amp; <a href='/artist'>performer</a>.</p><style>hidden</style><script>hidden</script><p>Second<br>line.</p>"
	if got := artistBiographyText(markup); got != "Composer & performer. Second line." {
		t.Fatalf("unexpected bio: %q", got)
	}
	if got := artistBiographyText("<p> </p>"); got != "" {
		t.Fatalf("empty bio should be omitted, got %q", got)
	}
	if got := artistBiographyText(strings.Repeat("é", 1600)); !strings.HasSuffix(got, "…") || utf8.RuneCountInString(got) != 1500 || !utf8.ValidString(got) {
		t.Fatal("long bio truncated at an invalid boundary")
	}
}
