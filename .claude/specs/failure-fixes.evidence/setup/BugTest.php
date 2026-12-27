<?php
use PHPUnit\Framework\TestCase;

final class BugTest extends TestCase
{
    protected function setUp(): void
    {
        $this->ready();
    }

    private function ready(): void
    {
        if ($this->name() === 'testHooked') self::assertTrue(false, 'db down');
    }

    public function testHooked(): void
    {
        self::assertSame(1, 2);
    }

    public function testBody(): void
    {
        self::assertSame(1, 2);
    }
}
